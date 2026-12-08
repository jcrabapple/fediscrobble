import { error, json } from '@sveltejs/kit';
import { and, eq, gte, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { nowPlaying, releases, scrobbles } from '#lib/server/db/schema';
import { shareSpinToFediverse } from '#lib/server/federation';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		scrobbleId?: string;
		useNowPlaying?: boolean;
		comment?: string;
		postToMastodon?: boolean;
	} | null;

	let trackName = '';
	let artistName = '';
	let albumName = '';
	let coverUrl: string | null = null;

	if (body?.scrobbleId) {
		const [row] = await db
			.select({
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				coverUrl: sql<string | null>`coalesce(${releases.customCoverUrl}, ${releases.coverUrl})`
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(eq(scrobbles.id, body.scrobbleId), eq(scrobbles.actorId, locals.user.actor.id)))
			.limit(1);

		if (!row) {
			error(404, 'Scrobble not found');
		}
		trackName = row.trackName;
		artistName = row.artistName;
		albumName = row.albumName;
		coverUrl = row.coverUrl;
	} else if (body?.useNowPlaying) {
		const [np] = await db
			.select()
			.from(nowPlaying)
			.where(
				and(eq(nowPlaying.actorId, locals.user.actor.id), gte(nowPlaying.expiresAt, new Date()))
			)
			.limit(1);
		if (!np) {
			error(404, 'Nothing currently playing');
		}
		trackName = np.trackName;
		artistName = np.artistName;
		albumName = np.albumName;
		coverUrl = np.coverUrl;
	} else {
		error(400, 'Provide scrobbleId or useNowPlaying');
	}

	const result = await shareSpinToFediverse({
		actorId: locals.user.actor.id,
		username: locals.user.account.username,
		instanceDomain: locals.user.account.instanceDomain,
		accessToken: locals.user.account.accessToken,
		trackName,
		artistName,
		albumName,
		coverUrl,
		comment: body?.comment,
		postToMastodon: Boolean(body?.postToMastodon)
	});

	return json(result);
};
