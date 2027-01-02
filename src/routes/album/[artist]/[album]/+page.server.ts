import { error } from '@sveltejs/kit';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { releases, scrobbles } from '#lib/server/db/schema';
import { getAlbumEntityInfo, parseEntityPeriod, parseEntityScope } from '#lib/server/entities';
import { getPublicOrigin } from '#lib/server/federation';
import { normalizeKeyPart } from '#lib/server/metadata';

export const load: PageServerLoad = async ({ params, url, locals }) => {
	const period = parseEntityPeriod(url.searchParams.get('period'));
	const viewerActorId = locals.user?.actor.id ?? null;
	const scope = parseEntityScope(url.searchParams.get('scope'), viewerActorId);
	const publicOrigin = getPublicOrigin(url.origin);
	const entity = await getAlbumEntityInfo(params.artist, params.album, {
		period,
		scope,
		recentLimit: 20,
		viewerActorId,
		origin: publicOrigin
	});

	if (!entity) {
		error(404, 'Album not found');
	}

	const normArtistKey = normalizeKeyPart(entity.artist);
	const otherAlbums = await db
		.select({
			releaseId: releases.id,
			album: releases.albumName,
			artist: releases.artistName,
			coverUrl: releases.coverUrl,
			plays: sql<number>`count(*)`.as('plays')
		})
		.from(scrobbles)
		.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(
			and(
				inArray(scrobbles.visibility, ['public', 'unlisted']),
				normArtistKey
					? eq(scrobbles.normalizedArtistKey, normArtistKey)
					: sql`lower(${scrobbles.artistName}) = ${entity.artist.toLowerCase()}`,
				sql`trim(${releases.albumName}) != ''`,
				...(entity.release_id ? [ne(releases.id, entity.release_id)] : [])
			)
		)
		.groupBy(releases.id)
		.orderBy(desc(sql`count(*)`))
		.limit(6);

	return {
		entity,
		otherAlbums: otherAlbums.map((a) => ({
			release_id: a.releaseId,
			album: a.album,
			artist: a.artist,
			cover_url: a.coverUrl,
			plays: Number(a.plays)
		})),
		period,
		scope,
		publicOrigin
	};
};
