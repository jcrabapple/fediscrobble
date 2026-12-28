import { json } from '@sveltejs/kit';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { nowPlaying, releases, scrobbles } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import {
	CORS_HEADERS,
	corsPreflight,
	resolvePublicActor,
	resolvePublicProfileWebUrl
} from '#lib/server/public-api';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, url }) => {
	const resolved = await resolvePublicActor(params.handle);
	if (!resolved) {
		return json({ error: 'Actor not found' }, { status: 404, headers: CORS_HEADERS });
	}

	const origin = getPublicOrigin(url.origin);
	const profileUrl = resolvePublicProfileWebUrl(resolved.actor, resolved.username, origin);

	const now = new Date();
	const [current] = await db
		.select({
			trackName: nowPlaying.trackName,
			artistName: nowPlaying.artistName,
			albumName: nowPlaying.albumName,
			coverUrl: nowPlaying.coverUrl,
			releaseCoverUrl: releases.coverUrl,
			expiresAt: nowPlaying.expiresAt
		})
		.from(nowPlaying)
		.leftJoin(releases, eq(nowPlaying.releaseId, releases.id))
		.where(
			and(
				eq(nowPlaying.actorId, resolved.actor.id),
				gte(nowPlaying.expiresAt, now),
				inArray(nowPlaying.visibility, ['public', 'unlisted'])
			)
		)
		.limit(1);

	if (current) {
		return json(
			{
				playing: true,
				actor: {
					handle: resolved.actor.handle,
					display_name: resolved.actor.displayName || resolved.actor.handle,
					url: profileUrl
				},
				track: current.trackName,
				artist: current.artistName,
				album: current.albumName,
				cover_url: current.coverUrl ?? current.releaseCoverUrl ?? null,
				started_at: null,
				expires_at: current.expiresAt.toISOString(),
				url: profileUrl
			},
			{
				headers: {
					...CORS_HEADERS,
					'Cache-Control': 'public, max-age=15'
				}
			}
		);
	}

	const [lastPlay] = await db
		.select({
			trackName: scrobbles.trackName,
			artistName: scrobbles.artistName,
			albumName: scrobbles.albumName,
			listenedAt: scrobbles.listenedAt,
			coverUrl: releases.coverUrl
		})
		.from(scrobbles)
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(
			and(
				eq(scrobbles.actorId, resolved.actor.id),
				inArray(scrobbles.visibility, ['public', 'unlisted'])
			)
		)
		.orderBy(desc(scrobbles.listenedAt))
		.limit(1);

	return json(
		{
			playing: false,
			actor: {
				handle: resolved.actor.handle,
				display_name: resolved.actor.displayName || resolved.actor.handle,
				url: profileUrl
			},
			track: lastPlay?.trackName ?? null,
			artist: lastPlay?.artistName ?? null,
			album: lastPlay?.albumName ?? null,
			cover_url: lastPlay?.coverUrl ?? null,
			started_at: lastPlay ? lastPlay.listenedAt.toISOString() : null,
			expires_at: null,
			url: profileUrl
		},
		{
			headers: {
				...CORS_HEADERS,
				'Cache-Control': 'public, max-age=30'
			}
		}
	);
};
