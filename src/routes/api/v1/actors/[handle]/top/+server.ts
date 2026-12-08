import { json } from '@sveltejs/kit';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { releases, scrobbles } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import { CORS_HEADERS, corsPreflight, resolvePublicActor } from '#lib/server/public-api';
import type { StatsPeriod } from '#lib/server/scrobble';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, url }) => {
	const resolved = await resolvePublicActor(params.handle);
	if (!resolved) {
		return json({ error: 'Actor not found' }, { status: 404, headers: CORS_HEADERS });
	}

	const rawPeriod = url.searchParams.get('period');
	const period: StatsPeriod = rawPeriod === '30d' || rawPeriod === 'all' ? rawPeriod : '7d';
	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '10', 10);
	const limit = Number.isFinite(rawLimit) ? Math.min(25, Math.max(1, rawLimit)) : 10;

	const since =
		period === '7d'
			? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
			: period === '30d'
				? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
				: null;

	const baseClause = and(
		eq(scrobbles.actorId, resolved.actor.id),
		inArray(scrobbles.visibility, ['public', 'unlisted'])
	);
	const whereClause = since ? and(baseClause, gte(scrobbles.listenedAt, since)) : baseClause;

	const [countRow, topArtists, topAlbums, topTracks] = await Promise.all([
		db
			.select({ total: sql<number>`count(*)` })
			.from(scrobbles)
			.where(whereClause)
			.then((rows) => rows[0]),
		db
			.select({
				artist: scrobbles.artistName,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.where(whereClause)
			.groupBy(scrobbles.artistName)
			.orderBy(desc(sql`count(*)`))
			.limit(limit),
		db
			.select({
				release_id: releases.id,
				artist: releases.artistName,
				album: releases.albumName,
				cover_url: sql<string | null>`coalesce(${releases.customCoverUrl}, ${releases.coverUrl})`,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(whereClause)
			.groupBy(releases.id)
			.orderBy(desc(sql`count(*)`))
			.limit(limit),
		db
			.select({
				track: scrobbles.trackName,
				artist: scrobbles.artistName,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.where(whereClause)
			.groupBy(scrobbles.normalizedTrackKey)
			.orderBy(desc(sql`count(*)`))
			.limit(limit)
	]);

	const origin = getPublicOrigin(url.origin);
	const profileUrl = resolved.username
		? `${origin}/users/${encodeURIComponent(resolved.username)}`
		: resolved.actor.uri;

	return json(
		{
			actor: {
				handle: resolved.actor.handle,
				display_name: resolved.actor.displayName || resolved.actor.handle,
				url: profileUrl
			},
			period,
			total_scrobbles: Number(countRow?.total ?? 0),
			top_artists: topArtists.map((a) => ({ artist: a.artist, plays: Number(a.plays) })),
			top_albums: topAlbums.map((a) => ({
				release_id: a.release_id,
				artist: a.artist,
				album: a.album,
				cover_url: a.cover_url,
				plays: Number(a.plays)
			})),
			top_tracks: topTracks.map((t) => ({
				track: t.track,
				artist: t.artist,
				plays: Number(t.plays)
			}))
		},
		{
			headers: {
				...CORS_HEADERS,
				'Cache-Control': 'public, max-age=60'
			}
		}
	);
};
