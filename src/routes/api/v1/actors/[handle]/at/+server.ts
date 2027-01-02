import { json } from '@sveltejs/kit';
import { and, desc, eq, gte, inArray, lte, or } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { nowPlaying, releases, scrobbles } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import {
	CORS_HEADERS,
	corsPreflight,
	parseQueryTimestamp,
	resolvePublicActor,
	resolvePublicProfileWebUrl,
	type ListeningAtMatch
} from '#lib/server/public-api';

const DEFAULT_WINDOW_SEC = 300;
const MIN_WINDOW_SEC = 60;
const MAX_WINDOW_SEC = 900;
const MAX_BATCH_TIMESTAMPS = 50;
const MAX_CANDIDATE_SCROBBLES = 1000;
const MIN_QUERY_EPOCH_MS = Date.UTC(1990, 0, 1);
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
const MAX_TRACK_SPAN_MS = 2 * 60 * 60 * 1000;
const COMPLETION_TIMESTAMP_SOURCES = new Set(['spotify', 'plex']);

function isTimestampInAllowedRange(date: Date): boolean {
	const ms = date.getTime();
	return ms >= MIN_QUERY_EPOCH_MS && ms <= Date.now() + MAX_FUTURE_SKEW_MS;
}

function mergeTimeIntervals(
	intervals: Array<{ startMs: number; endMs: number }>
): Array<{ startMs: number; endMs: number }> {
	if (intervals.length <= 1) return intervals;
	const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
	const merged: Array<{ startMs: number; endMs: number }> = [sorted[0]];
	for (let i = 1; i < sorted.length; i++) {
		const prev = merged[merged.length - 1];
		const curr = sorted[i];
		if (curr.startMs <= prev.endMs) {
			prev.endMs = Math.max(prev.endMs, curr.endMs);
		} else {
			merged.push({ ...curr });
		}
	}
	return merged;
}

export const OPTIONS: RequestHandler = () => corsPreflight();

function clampWindowSeconds(raw: string | number | null | undefined): number {
	const parsed =
		typeof raw === 'number' ? raw : raw ? Number.parseInt(String(raw), 10) : DEFAULT_WINDOW_SEC;
	if (!Number.isFinite(parsed)) return DEFAULT_WINDOW_SEC;
	return Math.min(MAX_WINDOW_SEC, Math.max(MIN_WINDOW_SEC, Math.floor(parsed)));
}

async function resolveMatchesForTimestamps(
	actorId: string,
	username: string | null,
	origin: string,
	timestamps: Array<{ raw: string; date: Date }>,
	windowSec: number
): Promise<Map<string, ListeningAtMatch>> {
	const results = new Map<string, ListeningAtMatch>();
	if (timestamps.length === 0) return results;

	const windowMs = windowSec * 1000;
	const now = new Date();
	const nowMs = now.getTime();

	let hasRecentQuery = false;

	const rawIntervals: Array<{ startMs: number; endMs: number }> = [];
	for (const { date } of timestamps) {
		const ms = date.getTime();
		rawIntervals.push({
			startMs: ms - windowMs - MAX_TRACK_SPAN_MS,
			endMs: ms + windowMs + MAX_TRACK_SPAN_MS
		});
		if (Math.abs(nowMs - ms) <= windowMs) {
			hasRecentQuery = true;
		}
	}

	const mergedIntervals = mergeTimeIntervals(rawIntervals);
	const timeWindowPredicates = mergedIntervals.map(({ startMs, endMs }) =>
		and(gte(scrobbles.listenedAt, new Date(startMs)), lte(scrobbles.listenedAt, new Date(endMs)))
	);

	const [candidateScrobbles, currentNowPlaying] = await Promise.all([
		db
			.select({
				id: scrobbles.id,
				source: scrobbles.source,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				durationMs: scrobbles.durationMs,
				listenedAt: scrobbles.listenedAt,
				coverUrl: releases.coverUrl
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(
				and(
					eq(scrobbles.actorId, actorId),
					inArray(scrobbles.visibility, ['public', 'unlisted']),
					timeWindowPredicates.length === 1 ? timeWindowPredicates[0] : or(...timeWindowPredicates)
				)
			)
			.orderBy(desc(scrobbles.listenedAt))
			.limit(MAX_CANDIDATE_SCROBBLES),
		hasRecentQuery
			? db
					.select({
						trackName: nowPlaying.trackName,
						artistName: nowPlaying.artistName,
						albumName: nowPlaying.albumName,
						coverUrl: nowPlaying.coverUrl,
						releaseCoverUrl: releases.coverUrl
					})
					.from(nowPlaying)
					.leftJoin(releases, eq(nowPlaying.releaseId, releases.id))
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
			const rowMs = row.listenedAt.getTime();
			const trackSpanMs =
				typeof row.durationMs === 'number' && row.durationMs > 0
					? Math.min(row.durationMs, MAX_TRACK_SPAN_MS)
					: 0;
			const isCompletionSource = COMPLETION_TIMESTAMP_SOURCES.has(row.source);
			const startMs = isCompletionSource ? rowMs - trackSpanMs : rowMs;
			const endMs = isCompletionSource ? rowMs : rowMs + trackSpanMs;
			const delta =
				targetMs >= startMs && targetMs <= endMs
					? 0
					: Math.min(Math.abs(startMs - targetMs), Math.abs(endMs - targetMs));
			if (delta <= windowMs && delta < bestDeltaMs) {
				best = row;
				bestDeltaMs = delta;
			}
		}

		// Fall back to live now_playing only for posts made right now (within <= 3m) when no scrobble was recorded yet
		const liveHorizonMs = Math.min(windowMs, 180_000);
		const useLive =
			Boolean(currentNowPlaying) &&
			!best &&
			targetMs <= nowMs + 30_000 &&
			nowMs - targetMs <= liveHorizonMs;

		if (useLive && currentNowPlaying) {
			results.set(raw, {
				matched: true,
				live: true,
				ts: isoTs,
				track: currentNowPlaying.trackName,
				artist: currentNowPlaying.artistName,
				album: currentNowPlaying.albumName,
				cover_url: currentNowPlaying.coverUrl ?? currentNowPlaying.releaseCoverUrl ?? null,
				listened_at: null,
				delta_seconds: Math.round(Math.abs(nowMs - targetMs) / 1000),
				listen_url: null
			});
		} else if (best) {
			const listenUrl = username
				? `${origin}/users/${encodeURIComponent(username)}/listens/${encodeURIComponent(best.id)}`
				: null;
			results.set(raw, {
				matched: true,
				live: false,
				ts: isoTs,
				track: best.trackName,
				artist: best.artistName,
				album: best.albumName,
				cover_url: best.coverUrl,
				listened_at: best.listenedAt.toISOString(),
				delta_seconds: Math.round(bestDeltaMs / 1000),
				listen_url: listenUrl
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
				delta_seconds: null,
				listen_url: null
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
	const profileUrl = resolvePublicProfileWebUrl(resolved.actor, resolved.username, origin);

	const actorInfo = {
		handle: resolved.actor.handle,
		display_name: resolved.actor.displayName || resolved.actor.handle,
		url: profileUrl
	};

	const rawList = rawTsParam
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);

	if (rawList.length === 0) {
		return json(
			{ error: 'Query parameter "ts" must contain at least one timestamp' },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	if (rawList.length > MAX_BATCH_TIMESTAMPS) {
		return json(
			{ error: `At most ${MAX_BATCH_TIMESTAMPS} timestamps per request` },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const parsedList: Array<{ raw: string; date: Date }> = [];
	for (const raw of rawList) {
		const date = parseQueryTimestamp(raw);
		if (!date || !isTimestampInAllowedRange(date)) {
			return json({ error: `Invalid timestamp: ${raw}` }, { status: 400, headers: CORS_HEADERS });
		}
		parsedList.push({ raw, date });
	}

	const matches = await resolveMatchesForTimestamps(
		resolved.actor.id,
		resolved.username,
		origin,
		parsedList,
		windowSec
	);
	const historicalCutoffMs = (windowSec + 120) * 1000;
	const isHistorical = parsedList.every((p) => Date.now() - p.date.getTime() > historicalCutoffMs);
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
		if (!date || !isTimestampInAllowedRange(date)) {
			return json({ error: `Invalid timestamp: ${raw}` }, { status: 400, headers: CORS_HEADERS });
		}
		parsedList.push({ raw, date });
	}

	const windowSec = clampWindowSeconds(body.window ?? url.searchParams.get('window'));
	const origin = getPublicOrigin(url.origin);
	const profileUrl = resolvePublicProfileWebUrl(resolved.actor, resolved.username, origin);

	const matches = await resolveMatchesForTimestamps(
		resolved.actor.id,
		resolved.username,
		origin,
		parsedList,
		windowSec
	);
	const historicalCutoffMs = (windowSec + 120) * 1000;
	const isHistorical = parsedList.every((p) => Date.now() - p.date.getTime() > historicalCutoffMs);
	const cacheControl = isHistorical ? 'public, max-age=3600' : 'public, max-age=30';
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
		{ headers: { ...CORS_HEADERS, 'Cache-Control': cacheControl } }
	);
};
