import { json } from '@sveltejs/kit';
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { nowPlaying, releases, scrobbles } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import {
	CORS_HEADERS,
	corsPreflight,
	parseQueryTimestamp,
	resolvePublicActor,
	type ListeningAtMatch
} from '#lib/server/public-api';

const DEFAULT_WINDOW_SEC = 300;
const MIN_WINDOW_SEC = 60;
const MAX_WINDOW_SEC = 900;
const MAX_BATCH_TIMESTAMPS = 50;

export const OPTIONS: RequestHandler = () => corsPreflight();

function clampWindowSeconds(raw: string | number | null | undefined): number {
	const parsed =
		typeof raw === 'number' ? raw : raw ? Number.parseInt(String(raw), 10) : DEFAULT_WINDOW_SEC;
	if (!Number.isFinite(parsed)) return DEFAULT_WINDOW_SEC;
	return Math.min(MAX_WINDOW_SEC, Math.max(MIN_WINDOW_SEC, Math.floor(parsed)));
}

async function resolveMatchesForTimestamps(
	actorId: string,
	timestamps: Array<{ raw: string; date: Date }>,
	windowSec: number
): Promise<Map<string, ListeningAtMatch>> {
	const results = new Map<string, ListeningAtMatch>();
	if (timestamps.length === 0) return results;

	const windowMs = windowSec * 1000;
	const now = new Date();
	const nowMs = now.getTime();

	let minMs = Infinity;
	let maxMs = -Infinity;
	let hasRecentQuery = false;

	for (const { date } of timestamps) {
		const ms = date.getTime();
		if (ms - windowMs < minMs) minMs = ms - windowMs;
		if (ms + windowMs > maxMs) maxMs = ms + windowMs;
		if (Math.abs(nowMs - ms) <= windowMs) {
			hasRecentQuery = true;
		}
	}

	const [candidateScrobbles, currentNowPlaying] = await Promise.all([
		db
			.select({
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				listenedAt: scrobbles.listenedAt,
				coverUrl: sql<string | null>`coalesce(${releases.customCoverUrl}, ${releases.coverUrl})`
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(
				and(
					eq(scrobbles.actorId, actorId),
					inArray(scrobbles.visibility, ['public', 'unlisted']),
					gte(scrobbles.listenedAt, new Date(minMs)),
					lte(scrobbles.listenedAt, new Date(maxMs))
				)
			),
		hasRecentQuery
			? db
					.select()
					.from(nowPlaying)
					.where(
						and(
							eq(nowPlaying.actorId, actorId),
							gte(nowPlaying.expiresAt, now),
							inArray(nowPlaying.visibility, ['public', 'unlisted'])
						)
					)
					.limit(1)
					.then((r) => r[0] ?? null)
			: Promise.resolve(null)
	]);

	for (const { raw, date } of timestamps) {
		const targetMs = date.getTime();
		const isoTs = date.toISOString();

		let best: (typeof candidateScrobbles)[number] | null = null;
		let bestDeltaMs = Infinity;

		for (const row of candidateScrobbles) {
			const delta = Math.abs(row.listenedAt.getTime() - targetMs);
			if (delta <= windowMs && delta < bestDeltaMs) {
				best = row;
				bestDeltaMs = delta;
			}
		}

		// Prefer live now_playing when querying right now (<= 60s ago) or when no scrobble matched within window
		const useLive =
			currentNowPlaying &&
			Math.abs(nowMs - targetMs) <= windowMs &&
			(!best || Math.abs(nowMs - targetMs) <= 60_000);

		if (useLive && currentNowPlaying) {
			results.set(raw, {
				matched: true,
				live: true,
				ts: isoTs,
				track: currentNowPlaying.trackName,
				artist: currentNowPlaying.artistName,
				album: currentNowPlaying.albumName,
				cover_url: currentNowPlaying.coverUrl,
				listened_at: null,
				delta_seconds: Math.round(Math.abs(nowMs - targetMs) / 1000)
			});
		} else if (best) {
			results.set(raw, {
				matched: true,
				live: false,
				ts: isoTs,
				track: best.trackName,
				artist: best.artistName,
				album: best.albumName,
				cover_url: best.coverUrl,
				listened_at: best.listenedAt.toISOString(),
				delta_seconds: Math.round(bestDeltaMs / 1000)
			});
		} else {
			results.set(raw, {
				matched: false,
				live: false,
				ts: isoTs,
				track: null,
				artist: null,
				album: null,
				cover_url: null,
				listened_at: null,
				delta_seconds: null
			});
		}
	}

	return results;
}

export const GET: RequestHandler = async ({ params, url }) => {
	const resolved = await resolvePublicActor(params.handle);
	if (!resolved) {
		return json({ error: 'Actor not found' }, { status: 404, headers: CORS_HEADERS });
	}

	const rawTsParam = url.searchParams.get('ts')?.trim() || '';
	if (!rawTsParam) {
		return json(
			{ error: 'Query parameter "ts" (ISO 8601 or Unix timestamp) is required' },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const windowSec = clampWindowSeconds(url.searchParams.get('window'));
	const origin = getPublicOrigin(url.origin);
	const profileUrl = resolved.username
		? `${origin}/users/${encodeURIComponent(resolved.username)}`
		: resolved.actor.uri;

	const actorInfo = {
		handle: resolved.actor.handle,
		display_name: resolved.actor.displayName || resolved.actor.handle,
		url: profileUrl
	};

	const rawList = rawTsParam
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);

	if (rawList.length > MAX_BATCH_TIMESTAMPS) {
		return json(
			{ error: `At most ${MAX_BATCH_TIMESTAMPS} timestamps per request` },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const parsedList: Array<{ raw: string; date: Date }> = [];
	for (const raw of rawList) {
		const date = parseQueryTimestamp(raw);
		if (!date) {
			return json({ error: `Invalid timestamp: ${raw}` }, { status: 400, headers: CORS_HEADERS });
		}
		parsedList.push({ raw, date });
	}

	const matches = await resolveMatchesForTimestamps(resolved.actor.id, parsedList, windowSec);
	const isHistorical = parsedList.every((p) => Date.now() - p.date.getTime() > 10 * 60 * 1000);
	const cacheControl = isHistorical ? 'public, max-age=3600' : 'public, max-age=30';

	if (parsedList.length === 1) {
		const match = matches.get(parsedList[0].raw)!;
		return json(
			{
				...match,
				actor: actorInfo,
				window_seconds: windowSec,
				url: profileUrl
			},
			{
				headers: {
					...CORS_HEADERS,
					'Cache-Control': cacheControl
				}
			}
		);
	}

	const resultsObj: Record<string, ListeningAtMatch | null> = {};
	for (const { raw } of parsedList) {
		const match = matches.get(raw);
		resultsObj[raw] = match?.matched ? match : null;
	}

	return json(
		{
			actor: actorInfo,
			window_seconds: windowSec,
			results: resultsObj
		},
		{
			headers: {
				...CORS_HEADERS,
				'Cache-Control': cacheControl
			}
		}
	);
};

export const POST: RequestHandler = async ({ params, request, url }) => {
	const resolved = await resolvePublicActor(params.handle);
	if (!resolved) {
		return json({ error: 'Actor not found' }, { status: 404, headers: CORS_HEADERS });
	}

	const body = (await request.json().catch(() => null)) as {
		timestamps?: string[];
		window?: number;
	} | null;

	if (!Array.isArray(body?.timestamps) || body.timestamps.length === 0) {
		return json(
			{ error: 'Body must contain a non-empty "timestamps" array' },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	if (body.timestamps.length > MAX_BATCH_TIMESTAMPS) {
		return json(
			{ error: `At most ${MAX_BATCH_TIMESTAMPS} timestamps per request` },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const parsedList: Array<{ raw: string; date: Date }> = [];
	for (const raw of body.timestamps) {
		if (typeof raw !== 'string') {
			return json(
				{ error: 'All timestamps must be strings' },
				{ status: 400, headers: CORS_HEADERS }
			);
		}
		const date = parseQueryTimestamp(raw);
		if (!date) {
			return json({ error: `Invalid timestamp: ${raw}` }, { status: 400, headers: CORS_HEADERS });
		}
		parsedList.push({ raw, date });
	}

	const windowSec = clampWindowSeconds(body.window ?? url.searchParams.get('window'));
	const origin = getPublicOrigin(url.origin);
	const profileUrl = resolved.username
		? `${origin}/users/${encodeURIComponent(resolved.username)}`
		: resolved.actor.uri;

	const matches = await resolveMatchesForTimestamps(resolved.actor.id, parsedList, windowSec);
	const resultsObj: Record<string, ListeningAtMatch | null> = {};
	for (const { raw } of parsedList) {
		const match = matches.get(raw);
		resultsObj[raw] = match?.matched ? match : null;
	}

	return json(
		{
			actor: {
				handle: resolved.actor.handle,
				display_name: resolved.actor.displayName || resolved.actor.handle,
				url: profileUrl
			},
			window_seconds: windowSec,
			results: resultsObj
		},
		{ headers: CORS_HEADERS }
	);
};
