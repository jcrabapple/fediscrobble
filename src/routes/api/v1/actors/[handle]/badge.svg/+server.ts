import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { nowPlaying, scrobbles } from '#lib/server/db/schema';
import {
	CORS_HEADERS,
	corsPreflight,
	renderNowPlayingBadgeSvg,
	resolvePublicActor
} from '#lib/server/public-api';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params }) => {
	const resolved = await resolvePublicActor(params.handle);
	if (!resolved) {
		return new Response('Actor not found', { status: 404, headers: CORS_HEADERS });
	}

	const now = new Date();
	const [current] = await db
		.select()
		.from(nowPlaying)
		.where(
			and(
				eq(nowPlaying.actorId, resolved.actor.id),
				gte(nowPlaying.expiresAt, now),
				inArray(nowPlaying.visibility, ['public', 'unlisted'])
			)
		)
		.limit(1);

	let svg: string;
	if (current) {
		svg = renderNowPlayingBadgeSvg({
			playing: true,
			track: current.trackName,
			artist: current.artistName,
			handle: resolved.actor.handle
		});
	} else {
		const [last] = await db
			.select({
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName
			})
			.from(scrobbles)
			.where(
				and(
					eq(scrobbles.actorId, resolved.actor.id),
					inArray(scrobbles.visibility, ['public', 'unlisted'])
				)
			)
			.orderBy(desc(scrobbles.listenedAt))
			.limit(1);

		svg = renderNowPlayingBadgeSvg({
			playing: false,
			track: last?.trackName ?? null,
			artist: last?.artistName ?? null,
			handle: resolved.actor.handle
		});
	}

	return new Response(svg, {
		status: 200,
		headers: {
			...CORS_HEADERS,
			'Content-Type': 'image/svg+xml; charset=utf-8',
			'Content-Security-Policy': "default-src 'none'; sandbox",
			'Cache-Control': 'public, max-age=30'
		}
	});
};
