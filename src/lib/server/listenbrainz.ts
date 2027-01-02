import { createHash } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { db } from './db';
import {
	actors,
	apFollows,
	localAccounts,
	nowPlaying,
	releases,
	scrobbles,
	trackFeedback
} from './db/schema';
import { deleteAtProtoPlayRecord } from './atproto';
import { emitDeleteForScrobble } from './federation';
import { normalizeAlbumKey, normalizeTrackKey } from './metadata';
import { resolvePublicActor } from './public-api';
import { extractAuthToken, findAccountByScrobbleToken } from './scrobble';
import { isAcceptedFollower } from './social';

export const LB_CORS_HEADERS: Record<string, string> = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

export function lbCorsPreflight(): Response {
	return new Response(null, { status: 204, headers: LB_CORS_HEADERS });
}

export function lbJson(
	data: unknown,
	status = 200,
	extraHeaders?: Record<string, string>
): Response {
	return json(data, { status, headers: { ...LB_CORS_HEADERS, ...extraHeaders } });
}

export function lbError(status: number, error: string): Response {
	return lbJson({ code: status, error }, status);
}

export type LbAuthenticatedCaller = NonNullable<
	Awaited<ReturnType<typeof findAccountByScrobbleToken>>
>;

export async function authenticateLbPost<T = Record<string, unknown>>(
	request: Request,
	url: URL
): Promise<{ caller: LbAuthenticatedCaller; body: T } | Response> {
	const token = extractAuthToken(request, url);
	if (!token) {
		return lbError(401, 'Missing authorization token.');
	}

	const caller = await findAccountByScrobbleToken(token);
	if (!caller) {
		return lbError(401, 'Invalid authorization token.');
	}

	let body: T;
	try {
		body = (await request.json()) as T;
	} catch {
		return lbError(400, 'Invalid JSON body.');
	}

	return { caller, body };
}

export function parseLbPagination(
	url: URL,
	defaults: { count?: number; offset?: number } = {}
): { count: number; offset: number } {
	const defaultCount = defaults.count ?? 25;
	const defaultOffset = defaults.offset ?? 0;
	const countRaw = Number.parseInt(url.searchParams.get('count') ?? String(defaultCount), 10);
	const offsetRaw = Number.parseInt(url.searchParams.get('offset') ?? String(defaultOffset), 10);
	return {
		count: Number.isFinite(countRaw) && countRaw > 0 ? countRaw : defaultCount,
		offset: Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : defaultOffset
	};
}

function parseArtistMbidList(rawJson: string | null | undefined): string[] {
	if (!rawJson) return [];
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		if (!Array.isArray(parsed)) return [];
		const out: string[] = [];
		for (const entry of parsed) {
			if (entry && typeof entry === 'object') {
				const mbid = (entry as { mbid?: unknown }).mbid;
				if (typeof mbid === 'string' && mbid.trim()) out.push(mbid.trim());
			}
		}
		return out;
	} catch {
		return [];
	}
}

function buildTrackMetadata(params: {
	artistName: string;
	trackName: string;
	albumName: string;
	durationMs?: number | null;
	recordingMbid?: string | null;
	recordingMsid: string;
	releaseMbid?: string | null;
	submissionClient?: string | null;
	trackMbId?: string | null;
	artistMbidsJson?: string | null;
	isrc?: string | null;
	originUrl?: string | null;
	mediaPlayer?: string | null;
}) {
	const releaseName = params.albumName.trim() || null;
	const recordingMbid = params.recordingMbid ?? null;
	const releaseMbid = params.releaseMbid ?? null;
	const trackMbid = params.trackMbId ?? recordingMbid;
	const artistMbids = parseArtistMbidList(params.artistMbidsJson);
	const isrc = params.isrc ?? null;
	const originUrl = params.originUrl ?? null;
	const mediaPlayer = params.mediaPlayer ?? null;

	return {
		artist_name: params.artistName,
		release_name: releaseName,
		track_name: params.trackName,
		additional_info: {
			duration_ms: params.durationMs ?? null,
			artist_mbids: artistMbids.length > 0 ? artistMbids : null,
			recording_mbid: recordingMbid,
			recording_msid: params.recordingMsid,
			release_mbid: releaseMbid,
			track_mbid: trackMbid,
			isrc,
			origin_url: originUrl,
			media_player: mediaPlayer,
			submission_client: params.submissionClient || 'FediScrobble',
			submission_client_version: null
		},
		mbid_mapping:
			releaseMbid || recordingMbid || trackMbid || artistMbids.length > 0
				? {
						artist_mbids: artistMbids.length > 0 ? artistMbids : null,
						recording_mbid: recordingMbid,
						track_mbid: trackMbid,
						release_mbid: releaseMbid
					}
				: null
	};
}

export function makeSyntheticMsid(artistName: string, trackName: string): string {
	const hex = createHash('sha256')
		.update(`fediscrobble:msid:${normalizeTrackKey(artistName, trackName)}`)
		.digest('hex');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export type ListenBrainzRange =
	| 'this_week'
	| 'week'
	| 'this_month'
	| 'month'
	| 'quarter'
	| 'half_yearly'
	| 'this_year'
	| 'year'
	| 'all_time';

const VALID_RANGES = new Set<ListenBrainzRange>([
	'this_week',
	'week',
	'this_month',
	'month',
	'quarter',
	'half_yearly',
	'this_year',
	'year',
	'all_time'
]);

export function normalizeLbRange(raw: string | null | undefined): ListenBrainzRange {
	const cleaned = (raw || '').trim().toLowerCase() as ListenBrainzRange;
	return VALID_RANGES.has(cleaned) ? cleaned : 'all_time';
}

export function computeLbRangeBounds(
	range: ListenBrainzRange,
	now = new Date()
): { fromDate: Date; toDate: Date; fromSec: number; toSec: number } {
	const toMs = now.getTime();
	const y = now.getUTCFullYear();
	const m = now.getUTCMonth();
	let fromMs: number;

	switch (range) {
		case 'this_week': {
			// Monday 00:00 UTC of current week
			const day = now.getUTCDay();
			const diffToMon = (day + 6) % 7;
			fromMs = Date.UTC(y, m, now.getUTCDate() - diffToMon, 0, 0, 0);
			break;
		}
		case 'week':
			fromMs = toMs - 7 * 86_400_000;
			break;
		case 'this_month':
			fromMs = Date.UTC(y, m, 1, 0, 0, 0);
			break;
		case 'month':
			fromMs = toMs - 30 * 86_400_000;
			break;
		case 'quarter':
			fromMs = toMs - 90 * 86_400_000;
			break;
		case 'half_yearly':
			fromMs = toMs - 180 * 86_400_000;
			break;
		case 'this_year':
			fromMs = Date.UTC(y, 0, 1, 0, 0, 0);
			break;
		case 'year':
			fromMs = toMs - 365 * 86_400_000;
			break;
		case 'all_time':
		default:
			// ListenBrainz minimum valid listen epoch (2002-10-01 UTC)
			fromMs = 1_033_430_400_000;
			break;
	}

	return {
		fromDate: new Date(fromMs),
		toDate: now,
		fromSec: Math.floor(fromMs / 1000),
		toSec: Math.floor(toMs / 1000)
	};
}

export async function resolveLbTargetAndVisibilities(
	rawUsername: string,
	request: Request,
	url: URL
): Promise<{
	actor: typeof actors.$inferSelect;
	account: typeof localAccounts.$inferSelect | null;
	username: string;
	includeFollowers: boolean;
	isAuthenticated: boolean;
	visibilities: Array<'public' | 'unlisted' | 'followers'>;
} | null> {
	const target = await resolvePublicActor(rawUsername);
	if (!target) return null;

	const token = extractAuthToken(request, url);
	let includeFollowers = false;
	let isAuthenticated = false;
	if (token) {
		const caller = await findAccountByScrobbleToken(token);
		if (caller) {
			isAuthenticated = true;
			includeFollowers =
				caller.actor.id === target.actor.id ||
				(await isAcceptedFollower(caller.actor.id, target.actor.id));
		}
	}

	const [account] = await db
		.select()
		.from(localAccounts)
		.where(eq(localAccounts.actorId, target.actor.id))
		.limit(1);

	return {
		actor: target.actor,
		account: account ?? null,
		username: target.username || target.actor.handle.replace(/^@/, ''),
		includeFollowers,
		isAuthenticated,
		visibilities: includeFollowers ? ['public', 'unlisted', 'followers'] : ['public', 'unlisted']
	};
}

export type LbResolvedTarget = NonNullable<
	Awaited<ReturnType<typeof resolveLbTargetAndVisibilities>>
>;

export async function requireLbUser(
	username: string,
	request: Request,
	url: URL
): Promise<LbResolvedTarget | Response> {
	const target = await resolveLbTargetAndVisibilities(username, request, url);
	if (!target) {
		return lbError(404, `Cannot find user: ${username}`);
	}
	return target;
}

export async function getLbUserListens(params: {
	actorId: string;
	visibilities: Array<'public' | 'unlisted' | 'followers'>;
	count: number;
	maxTs?: number | null;
	minTs?: number | null;
}) {
	const limit = Math.min(100, Math.max(1, params.count || 25));
	const baseVis = and(
		eq(scrobbles.actorId, params.actorId),
		inArray(scrobbles.visibility, params.visibilities)
	);

	const conditions = [baseVis];
	if (typeof params.maxTs === 'number' && Number.isFinite(params.maxTs) && params.maxTs > 0) {
		// ListenBrainz max_ts is exclusive (< max_ts seconds)
		conditions.push(lte(scrobbles.listenedAt, new Date(params.maxTs * 1000 - 1)));
	}
	if (typeof params.minTs === 'number' && Number.isFinite(params.minTs) && params.minTs > 0) {
		// ListenBrainz min_ts is exclusive (> min_ts seconds)
		conditions.push(gte(scrobbles.listenedAt, new Date((params.minTs + 1) * 1000)));
	}

	const isForwardFromMinTs =
		typeof params.minTs === 'number' &&
		Number.isFinite(params.minTs) &&
		params.minTs > 0 &&
		!(typeof params.maxTs === 'number' && Number.isFinite(params.maxTs) && params.maxTs > 0);

	const [rawRows, bounds] = await Promise.all([
		db
			.select({
				id: scrobbles.id,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				durationMs: scrobbles.durationMs,
				source: scrobbles.source,
				listenedAt: scrobbles.listenedAt,
				recordingMbid: scrobbles.recordingMbid,
				releaseMbid: releases.mbid,
				trackMbId: scrobbles.trackMbId,
				artistMbidsJson: scrobbles.artistMbidsJson,
				isrc: scrobbles.isrc,
				originUrl: scrobbles.originUrl,
				mediaPlayer: scrobbles.mediaPlayer
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(...conditions))
			.orderBy(isForwardFromMinTs ? asc(scrobbles.listenedAt) : desc(scrobbles.listenedAt))
			.limit(limit),
		db
			.select({
				latest: sql<number | null>`max(${scrobbles.listenedAt})`,
				oldest: sql<number | null>`min(${scrobbles.listenedAt})`
			})
			.from(scrobbles)
			.where(baseVis)
			.then((r) => r[0] ?? { latest: null, oldest: null })
	]);

	const rows = isForwardFromMinTs ? [...rawRows].reverse() : rawRows;

	const listens = rows.map((row) => {
		const tsSec = Math.floor(row.listenedAt.getTime() / 1000);

		return {
			inserted_at: tsSec,
			listened_at: tsSec,
			recording_msid: row.id,
			playing_now: null,
			track_metadata: buildTrackMetadata({
				artistName: row.artistName,
				trackName: row.trackName,
				albumName: row.albumName,
				durationMs: row.durationMs,
				recordingMbid: row.recordingMbid,
				recordingMsid: row.id,
				releaseMbid: row.releaseMbid,
				submissionClient: row.source,
				trackMbId: row.trackMbId,
				artistMbidsJson: row.artistMbidsJson,
				isrc: row.isrc,
				originUrl: row.originUrl,
				mediaPlayer: row.mediaPlayer
			})
		};
	});

	const toSecOrNull = (val: number | Date | null | undefined): number | null => {
		if (val === null || val === undefined) return null;
		const ms = val instanceof Date ? val.getTime() : Number(val);
		if (!Number.isFinite(ms) || ms <= 0) return null;
		return ms > 1e11 ? Math.floor(ms / 1000) : Math.floor(ms);
	};

	return {
		payload: {
			count: listens.length,
			latest_listen_ts: toSecOrNull(bounds.latest),
			oldest_listen_ts: toSecOrNull(bounds.oldest),
			listens
		}
	};
}

export async function getLbPlayingNow(params: {
	actorId: string;
	visibilities: Array<'public' | 'unlisted' | 'followers'>;
}) {
	const [current] = await db
		.select()
		.from(nowPlaying)
		.where(
			and(
				eq(nowPlaying.actorId, params.actorId),
				gte(nowPlaying.expiresAt, new Date()),
				inArray(nowPlaying.visibility, params.visibilities)
			)
		)
		.limit(1);

	if (!current) {
		return {
			payload: {
				count: 0,
				playing_now: true,
				latest_listen_ts: null,
				oldest_listen_ts: null,
				listens: []
			}
		};
	}

	let releaseMbid: string | null = null;
	if (current.albumName.trim()) {
		const [rel] = await db
			.select({ mbid: releases.mbid })
			.from(releases)
			.where(
				and(
					sql`lower(${releases.artistName}) = lower(${current.artistName})`,
					sql`lower(${releases.albumName}) = lower(${current.albumName})`
				)
			)
			.limit(1);
		releaseMbid = rel?.mbid ?? null;
	}

	const syntheticMsid = makeSyntheticMsid(current.artistName, current.trackName);

	return {
		payload: {
			count: 1,
			playing_now: true,
			latest_listen_ts: null,
			oldest_listen_ts: null,
			listens: [
				{
					inserted_at: null,
					listened_at: null,
					recording_msid: syntheticMsid,
					playing_now: true,
					track_metadata: buildTrackMetadata({
						artistName: current.artistName,
						trackName: current.trackName,
						albumName: current.albumName,
						recordingMsid: syntheticMsid,
						releaseMbid
					})
				}
			]
		}
	};
}

export async function getLbListenCount(params: {
	actorId: string;
	visibilities: Array<'public' | 'unlisted' | 'followers'>;
}) {
	const [row] = await db
		.select({ c: sql<number>`count(*)` })
		.from(scrobbles)
		.where(
			and(eq(scrobbles.actorId, params.actorId), inArray(scrobbles.visibility, params.visibilities))
		);

	return {
		payload: {
			count: Number(row?.c ?? 0)
		}
	};
}

export async function getLbFollowing(actorId: string, username: string) {
	const rows = await db
		.select({
			targetActor: actors,
			localUsername: localAccounts.username
		})
		.from(apFollows)
		.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
		.leftJoin(localAccounts, eq(localAccounts.actorId, actors.id))
		.where(and(eq(apFollows.followerActorId, actorId), eq(apFollows.state, 'accepted')))
		.orderBy(asc(apFollows.createdAt));

	const following = rows
		.map((r) => (r.localUsername ? r.localUsername : r.targetActor.handle.replace(/^@/, '')))
		.sort((a, b) => a.localeCompare(b));

	return {
		user: username,
		following
	};
}

export async function getLbStatsEntries(params: {
	actorId: string;
	visibilities: Array<'public' | 'unlisted' | 'followers'>;
	type: 'artists' | 'releases' | 'recordings';
	range: ListenBrainzRange;
	count: number;
	offset: number;
}) {
	const limit = Math.min(100, Math.max(1, params.count || 25));
	const offset = Math.max(0, params.offset || 0);
	const bounds = computeLbRangeBounds(params.range);
	const nowSec = bounds.toSec;

	const baseConditions = [
		eq(scrobbles.actorId, params.actorId),
		inArray(scrobbles.visibility, params.visibilities)
	];
	if (params.range !== 'all_time') {
		baseConditions.push(gte(scrobbles.listenedAt, bounds.fromDate));
	}

	if (params.type === 'artists') {
		const whereClause = and(...baseConditions);
		const [rows, totalRow] = await Promise.all([
			db
				.select({
					artistName: scrobbles.artistName,
					listenCount: sql<number>`count(*)`.as('listen_count')
				})
				.from(scrobbles)
				.where(whereClause)
				.groupBy(scrobbles.normalizedArtistKey)
				.orderBy(desc(sql`count(*)`))
				.limit(limit)
				.offset(offset),
			db
				.select({ total: sql<number>`count(distinct ${scrobbles.normalizedArtistKey})` })
				.from(scrobbles)
				.where(whereClause)
				.then((r) => r[0]?.total ?? 0)
		]);

		const entries = rows.map((r) => ({
			artist_mbids: null,
			artist_name: r.artistName,
			recording_mbid: null,
			release_mbid: null,
			release_name: null,
			track_name: null,
			listen_count: Number(r.listenCount)
		}));

		return {
			payload: {
				artists: entries,
				releases: null,
				recordings: null,
				count: entries.length,
				from_ts: bounds.fromSec,
				last_updated: nowSec,
				offset,
				range: params.range,
				to_ts: bounds.toSec,
				total_artist_count: Number(totalRow),
				total_release_count: null,
				total_recording_count: null
			}
		};
	}

	if (params.type === 'releases') {
		const whereClause = and(
			...baseConditions,
			ne(releases.albumName, ''),
			sql`trim(${releases.albumName}) != ''`
		);
		const [rows, totalRow] = await Promise.all([
			db
				.select({
					artistName: releases.artistName,
					albumName: releases.albumName,
					releaseMbid: releases.mbid,
					listenCount: sql<number>`count(*)`.as('listen_count')
				})
				.from(scrobbles)
				.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(whereClause)
				.groupBy(releases.id)
				.orderBy(desc(sql`count(*)`))
				.limit(limit)
				.offset(offset),
			db
				.select({ total: sql<number>`count(distinct ${releases.id})` })
				.from(scrobbles)
				.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(whereClause)
				.then((r) => r[0]?.total ?? 0)
		]);

		const entries = rows.map((r) => ({
			artist_mbids: null,
			artist_name: r.artistName,
			recording_mbid: null,
			release_mbid: r.releaseMbid ?? null,
			release_name: r.albumName.trim(),
			track_name: null,
			listen_count: Number(r.listenCount)
		}));

		return {
			payload: {
				artists: null,
				releases: entries,
				recordings: null,
				count: entries.length,
				from_ts: bounds.fromSec,
				last_updated: nowSec,
				offset,
				range: params.range,
				to_ts: bounds.toSec,
				total_artist_count: null,
				total_release_count: Number(totalRow),
				total_recording_count: null
			}
		};
	}

	// recordings (tracks)
	const whereClause = and(...baseConditions);
	const [rows, totalRow] = await Promise.all([
		db
			.select({
				artistName: scrobbles.artistName,
				trackName: scrobbles.trackName,
				albumName: scrobbles.albumName,
				recordingMbid: sql<string | null>`max(${scrobbles.recordingMbid})`,
				releaseMbid: sql<string | null>`max(${releases.mbid})`,
				listenCount: sql<number>`count(*)`.as('listen_count')
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(whereClause)
			.groupBy(scrobbles.normalizedTrackKey)
			.orderBy(desc(sql`count(*)`))
			.limit(limit)
			.offset(offset),
		db
			.select({ total: sql<number>`count(distinct ${scrobbles.normalizedTrackKey})` })
			.from(scrobbles)
			.where(whereClause)
			.then((r) => r[0]?.total ?? 0)
	]);

	const entries = rows.map((r) => ({
		artist_mbids: null,
		artist_name: r.artistName,
		recording_mbid: r.recordingMbid ?? null,
		release_mbid: r.releaseMbid ?? null,
		release_name: r.albumName.trim() || null,
		track_name: r.trackName,
		listen_count: Number(r.listenCount)
	}));

	return {
		payload: {
			artists: null,
			releases: null,
			recordings: entries,
			count: entries.length,
			from_ts: bounds.fromSec,
			last_updated: nowSec,
			offset,
			range: params.range,
			to_ts: bounds.toSec,
			total_artist_count: null,
			total_release_count: null,
			total_recording_count: Number(totalRow)
		}
	};
}

export async function getLbListeningActivity(params: {
	actorId: string;
	visibilities: Array<'public' | 'unlisted' | 'followers'>;
	range: ListenBrainzRange;
}) {
	const now = new Date();
	const bounds = computeLbRangeBounds(params.range, now);
	const nowSec = bounds.toSec;

	const conditions = [
		eq(scrobbles.actorId, params.actorId),
		inArray(scrobbles.visibility, params.visibilities)
	];
	if (params.range !== 'all_time') {
		conditions.push(gte(scrobbles.listenedAt, bounds.fromDate));
	}

	const bucketMode: 'year' | 'month' | 'day' =
		params.range === 'all_time'
			? 'year'
			: params.range === 'year' || params.range === 'this_year' || params.range === 'half_yearly'
				? 'month'
				: 'day';

	const fmt = bucketMode === 'day' ? '%Y-%m-%d' : bucketMode === 'month' ? '%Y-%m' : '%Y';
	const bucketExpr = sql<string>`strftime(${fmt}, ${scrobbles.listenedAt} / 1000, 'unixepoch')`;
	const groupedRows = await db
		.select({
			bucket: bucketExpr.as('bucket'),
			count: sql<number>`count(*)`.as('cnt')
		})
		.from(scrobbles)
		.where(and(...conditions))
		.groupBy(bucketExpr)
		.orderBy(asc(bucketExpr));

	const buckets = new Map<
		string,
		{ fromSec: number; toSec: number; label: string; count: number }
	>();

	// Seed buckets across the requested range so the histogram renders a continuous timeline
	if (bucketMode === 'day') {
		const startDayMs = Date.UTC(
			bounds.fromDate.getUTCFullYear(),
			bounds.fromDate.getUTCMonth(),
			bounds.fromDate.getUTCDate()
		);
		const endDayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
		// Cap seeded days at 92 (quarter)
		const firstMs = Math.max(startDayMs, endDayMs - 91 * 86_400_000);
		for (let t = firstMs; t <= endDayMs; t += 86_400_000) {
			const d = new Date(t);
			const key = d.toISOString().slice(0, 10);
			buckets.set(key, {
				fromSec: Math.floor(t / 1000),
				toSec: Math.floor((t + 86_400_000 - 1000) / 1000),
				label: key,
				count: 0
			});
		}
	} else if (bucketMode === 'month') {
		let y = bounds.fromDate.getUTCFullYear();
		let m = bounds.fromDate.getUTCMonth();
		const endY = now.getUTCFullYear();
		const endM = now.getUTCMonth();
		while (y < endY || (y === endY && m <= endM)) {
			const d = new Date(Date.UTC(y, m, 1));
			const nextM = Date.UTC(y, m + 1, 1);
			const key = `${y}-${String(m + 1).padStart(2, '0')}`;
			buckets.set(key, {
				fromSec: Math.floor(d.getTime() / 1000),
				toSec: Math.floor((nextM - 1000) / 1000),
				label: key,
				count: 0
			});
			m += 1;
			if (m > 11) {
				m = 0;
				y += 1;
			}
		}
	} else {
		const earliestKey = groupedRows[0]?.bucket;
		const parsedFirst = earliestKey ? Number.parseInt(earliestKey, 10) : NaN;
		const firstYear = Number.isFinite(parsedFirst) ? parsedFirst : now.getUTCFullYear();
		const startY = Math.max(2002, Math.min(firstYear, now.getUTCFullYear()));
		for (let y = startY; y <= now.getUTCFullYear(); y++) {
			const startMs = Date.UTC(y, 0, 1);
			const endMs = Date.UTC(y + 1, 0, 1) - 1000;
			const key = String(y);
			buckets.set(key, {
				fromSec: Math.floor(startMs / 1000),
				toSec: Math.floor(endMs / 1000),
				label: key,
				count: 0
			});
		}
	}

	for (const row of groupedRows) {
		if (!row.bucket) continue;
		const bucket = buckets.get(row.bucket);
		if (bucket) {
			bucket.count = Number(row.count);
		}
	}

	return {
		payload: {
			from_ts: bounds.fromSec,
			last_updated: nowSec,
			to_ts: bounds.toSec,
			listening_activity: [...buckets.values()].map((b) => ({
				from_ts: b.fromSec,
				to_ts: b.toSec,
				listen_count: b.count,
				time_range: b.label
			}))
		}
	};
}

export async function deleteLbListen(params: {
	actorId: string;
	recordingMsid: string;
	listenedAtSec?: number | null;
}): Promise<number> {
	const direct = await db
		.delete(scrobbles)
		.where(and(eq(scrobbles.actorId, params.actorId), eq(scrobbles.id, params.recordingMsid)))
		.returning({
			id: scrobbles.id,
			apActivityUri: scrobbles.apActivityUri,
			atprotoUri: scrobbles.atprotoUri,
			atprotoAlphaUri: scrobbles.atprotoAlphaUri,
			visibility: scrobbles.visibility
		});

	const deletedRows = [...direct];

	if (
		deletedRows.length === 0 &&
		typeof params.listenedAtSec === 'number' &&
		Number.isFinite(params.listenedAtSec) &&
		params.listenedAtSec > 0
	) {
		const start = new Date(params.listenedAtSec * 1000);
		const end = new Date((params.listenedAtSec + 1) * 1000 - 1);
		const candidates = await db
			.select({
				id: scrobbles.id,
				artistName: scrobbles.artistName,
				trackName: scrobbles.trackName
			})
			.from(scrobbles)
			.where(
				and(
					eq(scrobbles.actorId, params.actorId),
					gte(scrobbles.listenedAt, start),
					lte(scrobbles.listenedAt, end)
				)
			)
			.limit(10);

		const matched = candidates.find(
			(c) => makeSyntheticMsid(c.artistName, c.trackName) === params.recordingMsid
		);
		if (matched) {
			const fallback = await db
				.delete(scrobbles)
				.where(and(eq(scrobbles.actorId, params.actorId), eq(scrobbles.id, matched.id)))
				.returning({
					id: scrobbles.id,
					apActivityUri: scrobbles.apActivityUri,
					atprotoUri: scrobbles.atprotoUri,
					atprotoAlphaUri: scrobbles.atprotoAlphaUri,
					visibility: scrobbles.visibility
				});
			deletedRows.push(...fallback);
		}
	}

	for (const row of deletedRows) {
		if (row.apActivityUri) {
			void emitDeleteForScrobble({
				actorId: params.actorId,
				apActivityUri: row.apActivityUri,
				visibility: row.visibility
			});
		}
		if (row.atprotoUri) {
			void deleteAtProtoPlayRecord(params.actorId, row.atprotoUri);
		}
		if (row.atprotoAlphaUri) {
			void deleteAtProtoPlayRecord(params.actorId, row.atprotoAlphaUri);
		}
	}

	return deletedRows.length;
}

interface ResolvedFeedbackTrack {
	normalizedTrackKey: string;
	trackName: string;
	artistName: string;
	albumName: string;
	durationMs: number | null;
	recordingMbid: string | null;
	recordingMsid: string;
	releaseId: string | null;
	releaseMbid: string | null;
	visibility?: 'public' | 'unlisted' | 'followers';
}

async function resolveFeedbackTrack(params: {
	actorId: string;
	recordingMbid: string | null;
	recordingMsid: string | null;
	trackMetadata?: {
		artist_name?: string;
		track_name?: string;
		release_name?: string | null;
		additional_info?: {
			duration_ms?: number | null;
			release_mbid?: string | null;
			fediscrobble_visibility?: 'public' | 'unlisted' | 'followers' | null;
		} | null;
	} | null;
}): Promise<ResolvedFeedbackTrack | null> {
	const { actorId, recordingMbid, recordingMsid, trackMetadata } = params;

	// 1. Existing feedback row for this actor
	const fbFilters = [];
	if (recordingMsid) fbFilters.push(eq(trackFeedback.recordingMsid, recordingMsid));
	if (recordingMbid) fbFilters.push(eq(trackFeedback.recordingMbid, recordingMbid));
	if (fbFilters.length > 0) {
		const [existingFb] = await db
			.select()
			.from(trackFeedback)
			.where(and(eq(trackFeedback.actorId, actorId), or(...fbFilters)))
			.limit(1);
		if (existingFb) {
			return {
				normalizedTrackKey: existingFb.normalizedTrackKey,
				trackName: existingFb.trackName,
				artistName: existingFb.artistName,
				albumName: existingFb.albumName,
				durationMs: existingFb.durationMs ?? null,
				recordingMbid: recordingMbid ?? existingFb.recordingMbid ?? null,
				recordingMsid: recordingMsid ?? existingFb.recordingMsid,
				releaseId: existingFb.releaseId ?? null,
				releaseMbid: existingFb.releaseMbid ?? null,
				visibility: (existingFb.visibility as 'public' | 'unlisted' | 'followers') || 'public'
			};
		}
	}

	// 2. Scrobble owned by actor matching id (recording_msid) or recording_mbid
	const scrobbleFilters = [];
	if (recordingMsid) scrobbleFilters.push(eq(scrobbles.id, recordingMsid));
	if (recordingMbid) scrobbleFilters.push(eq(scrobbles.recordingMbid, recordingMbid));
	if (scrobbleFilters.length > 0) {
		const [scrobbleRow] = await db
			.select({
				id: scrobbles.id,
				releaseId: scrobbles.releaseId,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				normalizedTrackKey: scrobbles.normalizedTrackKey,
				durationMs: scrobbles.durationMs,
				recordingMbid: scrobbles.recordingMbid,
				visibility: scrobbles.visibility,
				releaseMbid: releases.mbid
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(eq(scrobbles.actorId, actorId), or(...scrobbleFilters)))
			.orderBy(desc(scrobbles.listenedAt))
			.limit(1);

		if (scrobbleRow) {
			return {
				normalizedTrackKey: scrobbleRow.normalizedTrackKey,
				trackName: scrobbleRow.trackName,
				artistName: scrobbleRow.artistName,
				albumName: scrobbleRow.albumName,
				durationMs: scrobbleRow.durationMs ?? null,
				recordingMbid: recordingMbid ?? scrobbleRow.recordingMbid ?? null,
				recordingMsid: scrobbleRow.id,
				releaseId: scrobbleRow.releaseId ?? null,
				releaseMbid: scrobbleRow.releaseMbid ?? null,
				visibility: (scrobbleRow.visibility as 'public' | 'unlisted' | 'followers') || 'public'
			};
		}
	}

	// 3. Synthetic playing-now msid match against current nowPlaying
	if (recordingMsid) {
		const [currentNp] = await db
			.select()
			.from(nowPlaying)
			.where(eq(nowPlaying.actorId, actorId))
			.limit(1);
		if (
			currentNp &&
			makeSyntheticMsid(currentNp.artistName, currentNp.trackName) === recordingMsid
		) {
			return {
				normalizedTrackKey: normalizeTrackKey(currentNp.artistName, currentNp.trackName),
				trackName: currentNp.trackName,
				artistName: currentNp.artistName,
				albumName: currentNp.albumName,
				durationMs: null,
				recordingMbid,
				recordingMsid,
				releaseId: currentNp.releaseId ?? null,
				releaseMbid: null,
				visibility: (currentNp.visibility as 'public' | 'unlisted' | 'followers') || 'public'
			};
		}
	}

	// 4. Explicit track_metadata provided in request
	if (
		typeof trackMetadata?.artist_name === 'string' &&
		trackMetadata.artist_name.trim() &&
		typeof trackMetadata?.track_name === 'string' &&
		trackMetadata.track_name.trim()
	) {
		const artistName = trackMetadata.artist_name.trim();
		const trackName = trackMetadata.track_name.trim();
		const albumName =
			typeof trackMetadata.release_name === 'string' ? trackMetadata.release_name.trim() : '';
		const normKey = normalizeTrackKey(artistName, trackName);
		let matchedReleaseId: string | null = null;
		if (albumName) {
			const [rel] = await db
				.select({ id: releases.id })
				.from(releases)
				.where(eq(releases.normalizedKey, normalizeAlbumKey(artistName, albumName)))
				.limit(1);
			matchedReleaseId = rel?.id ?? null;
		}
		const explicitVis = trackMetadata.additional_info?.fediscrobble_visibility;
		let resolvedVis: 'public' | 'unlisted' | 'followers' | undefined =
			explicitVis === 'public' || explicitVis === 'unlisted' || explicitVis === 'followers'
				? explicitVis
				: undefined;
		if (!resolvedVis) {
			// Check active nowPlaying first (e.g. private session loved before commit or via fallback MSID)
			const [npRow] = await db
				.select({
					artistName: nowPlaying.artistName,
					trackName: nowPlaying.trackName,
					visibility: nowPlaying.visibility
				})
				.from(nowPlaying)
				.where(eq(nowPlaying.actorId, actorId))
				.limit(1);
			if (npRow && normalizeTrackKey(npRow.artistName, npRow.trackName) === normKey) {
				resolvedVis = (npRow.visibility as 'public' | 'unlisted' | 'followers') || undefined;
			}
		}
		if (!resolvedVis) {
			const [recentRow] = await db
				.select({ visibility: scrobbles.visibility })
				.from(scrobbles)
				.where(and(eq(scrobbles.actorId, actorId), eq(scrobbles.normalizedTrackKey, normKey)))
				.orderBy(desc(scrobbles.listenedAt))
				.limit(1);
			if (recentRow?.visibility) {
				resolvedVis = (recentRow.visibility as 'public' | 'unlisted' | 'followers') || undefined;
			}
		}
		return {
			normalizedTrackKey: normKey,
			trackName,
			artistName,
			albumName,
			durationMs:
				typeof trackMetadata.additional_info?.duration_ms === 'number'
					? Math.round(trackMetadata.additional_info.duration_ms)
					: null,
			recordingMbid,
			recordingMsid: recordingMsid ?? makeSyntheticMsid(artistName, trackName),
			releaseId: matchedReleaseId,
			releaseMbid:
				typeof trackMetadata.additional_info?.release_mbid === 'string' &&
				trackMetadata.additional_info.release_mbid.trim()
					? trackMetadata.additional_info.release_mbid.trim()
					: null,
			visibility: resolvedVis
		};
	}

	return null;
}

export async function recordLbFeedback(params: {
	actorId: string;
	recordingMbid: string | null;
	recordingMsid: string | null;
	score: -1 | 0 | 1;
	trackMetadata?: {
		artist_name?: string;
		track_name?: string;
		release_name?: string | null;
		additional_info?: {
			duration_ms?: number | null;
			release_mbid?: string | null;
			fediscrobble_visibility?: 'public' | 'unlisted' | 'followers' | null;
		} | null;
	} | null;
}): Promise<void> {
	const resolved = await resolveFeedbackTrack(params);

	if (params.score === 0) {
		const deleteMatchers = [];
		if (resolved) {
			deleteMatchers.push(eq(trackFeedback.normalizedTrackKey, resolved.normalizedTrackKey));
		}
		if (params.recordingMsid) {
			deleteMatchers.push(eq(trackFeedback.recordingMsid, params.recordingMsid));
		}
		if (params.recordingMbid) {
			deleteMatchers.push(eq(trackFeedback.recordingMbid, params.recordingMbid));
		}
		if (deleteMatchers.length > 0) {
			await db
				.delete(trackFeedback)
				.where(and(eq(trackFeedback.actorId, params.actorId), or(...deleteMatchers)));
		}
		return;
	}

	if (!resolved) {
		return;
	}

	let visibility = resolved.visibility;
	if (!visibility) {
		const [acct] = await db
			.select({ defaultVisibility: localAccounts.defaultVisibility })
			.from(localAccounts)
			.where(eq(localAccounts.actorId, params.actorId))
			.limit(1);
		visibility = (acct?.defaultVisibility as 'public' | 'unlisted' | 'followers') || 'public';
	}

	const now = new Date();
	await db
		.insert(trackFeedback)
		.values({
			actorId: params.actorId,
			releaseId: resolved.releaseId,
			normalizedTrackKey: resolved.normalizedTrackKey,
			trackName: resolved.trackName,
			artistName: resolved.artistName,
			albumName: resolved.albumName,
			durationMs: resolved.durationMs,
			recordingMbid: resolved.recordingMbid,
			recordingMsid: resolved.recordingMsid,
			releaseMbid: resolved.releaseMbid,
			score: params.score,
			visibility,
			createdAt: now
		})
		.onConflictDoUpdate({
			target: [trackFeedback.actorId, trackFeedback.normalizedTrackKey],
			set: {
				releaseId: resolved.releaseId,
				trackName: resolved.trackName,
				artistName: resolved.artistName,
				albumName: resolved.albumName,
				durationMs: resolved.durationMs,
				recordingMbid: resolved.recordingMbid,
				recordingMsid: resolved.recordingMsid,
				releaseMbid: resolved.releaseMbid,
				score: params.score,
				visibility,
				createdAt: now
			}
		});
}

export async function getLbUserFeedback(params: {
	actorId: string;
	username: string;
	visibilities: Array<'public' | 'unlisted' | 'followers'>;
	count: number;
	offset: number;
	score?: number | null;
	includeMetadata?: boolean;
}) {
	const limit = Math.min(100, Math.max(1, params.count || 25));
	const offset = Math.max(0, params.offset || 0);
	const includeMetadata = params.includeMetadata !== false;

	const conditions = [
		eq(trackFeedback.actorId, params.actorId),
		inArray(trackFeedback.visibility, params.visibilities)
	];
	if (params.score === 1 || params.score === -1) {
		conditions.push(eq(trackFeedback.score, params.score));
	}
	const whereClause = and(...conditions);

	const [rows, totalRow] = await Promise.all([
		db
			.select()
			.from(trackFeedback)
			.where(whereClause)
			.orderBy(desc(trackFeedback.createdAt))
			.limit(limit)
			.offset(offset),
		db
			.select({ total: sql<number>`count(*)` })
			.from(trackFeedback)
			.where(whereClause)
			.then((r) => r[0]?.total ?? 0)
	]);

	const feedback = rows.map((row) => {
		const recordingMbid = row.recordingMbid ?? null;

		return {
			created: Math.floor(row.createdAt.getTime() / 1000),
			user_id: params.username,
			recording_mbid: recordingMbid,
			recording_msid: row.recordingMsid,
			score: row.score,
			track_metadata: includeMetadata
				? buildTrackMetadata({
						artistName: row.artistName,
						trackName: row.trackName,
						albumName: row.albumName,
						durationMs: row.durationMs,
						recordingMbid,
						recordingMsid: row.recordingMsid,
						releaseMbid: row.releaseMbid
					})
				: null
		};
	});

	return {
		count: feedback.length,
		offset,
		total_count: Number(totalRow),
		feedback
	};
}

export interface LovedTrackItem {
	normalizedTrackKey: string;
	trackName: string;
	artistName: string;
	albumName: string;
	recordingMsid: string;
	recordingMbid: string | null;
	coverUrl: string | null;
	createdAt: Date;
}

export async function getActorLikes(
	actorId: string,
	options: { limit?: number; offset?: number; includeFollowersOnly?: boolean } = {}
): Promise<{ items: LovedTrackItem[]; totalCount: number }> {
	const limit = Math.min(100, Math.max(1, options.limit ?? 25));
	const offset = Math.max(0, options.offset ?? 0);
	const allowedVisibilities: Array<'public' | 'unlisted' | 'followers'> =
		options.includeFollowersOnly ? ['public', 'unlisted', 'followers'] : ['public', 'unlisted'];
	const whereClause = and(
		eq(trackFeedback.actorId, actorId),
		eq(trackFeedback.score, 1),
		inArray(trackFeedback.visibility, allowedVisibilities)
	);

	const [rows, totalRow] = await Promise.all([
		db
			.select({
				normalizedTrackKey: trackFeedback.normalizedTrackKey,
				trackName: trackFeedback.trackName,
				artistName: trackFeedback.artistName,
				albumName: trackFeedback.albumName,
				recordingMsid: trackFeedback.recordingMsid,
				recordingMbid: trackFeedback.recordingMbid,
				coverUrl: releases.coverUrl,
				createdAt: trackFeedback.createdAt
			})
			.from(trackFeedback)
			.leftJoin(releases, eq(trackFeedback.releaseId, releases.id))
			.where(whereClause)
			.orderBy(desc(trackFeedback.createdAt))
			.limit(limit)
			.offset(offset),
		db
			.select({ total: sql<number>`count(*)` })
			.from(trackFeedback)
			.where(whereClause)
			.then((r) => Number(r[0]?.total ?? 0))
	]);

	// Backfill cover URLs via unique normalizedKey for legacy feedback rows lacking releaseId
	const missingCoverKeys = [
		...new Set(
			rows
				.filter((r) => !r.coverUrl && r.albumName.trim())
				.map((r) => normalizeAlbumKey(r.artistName, r.albumName))
		)
	];
	const coverByNormKey = new Map<string, string>();
	if (missingCoverKeys.length > 0) {
		const matchedReleases = await db
			.select({ normalizedKey: releases.normalizedKey, coverUrl: releases.coverUrl })
			.from(releases)
			.where(inArray(releases.normalizedKey, missingCoverKeys));
		for (const rel of matchedReleases) {
			if (rel.coverUrl) coverByNormKey.set(rel.normalizedKey, rel.coverUrl);
		}
	}

	return {
		items: rows.map((r) => ({
			normalizedTrackKey: r.normalizedTrackKey,
			trackName: r.trackName,
			artistName: r.artistName,
			albumName: r.albumName,
			recordingMsid: r.recordingMsid,
			recordingMbid: r.recordingMbid ?? null,
			coverUrl:
				r.coverUrl ??
				(r.albumName.trim()
					? (coverByNormKey.get(normalizeAlbumKey(r.artistName, r.albumName)) ?? null)
					: null),
			createdAt: r.createdAt
		})),
		totalCount: totalRow
	};
}

export async function getLbFollowers(actorId: string, username: string) {
	const rows = await db
		.select({
			followerActor: actors,
			localUsername: localAccounts.username
		})
		.from(apFollows)
		.innerJoin(actors, eq(apFollows.followerActorId, actors.id))
		.leftJoin(localAccounts, eq(localAccounts.actorId, actors.id))
		.where(and(eq(apFollows.targetActorId, actorId), eq(apFollows.state, 'accepted')))
		.orderBy(asc(apFollows.createdAt));

	const followers = rows
		.map((r) => (r.localUsername ? r.localUsername : r.followerActor.handle.replace(/^@/, '')))
		.sort((a, b) => a.localeCompare(b));

	return {
		user: username,
		followers
	};
}

const DOW_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export async function getLbDailyActivity(params: {
	actorId: string;
	visibilities: Array<'public' | 'unlisted' | 'followers'>;
	range: ListenBrainzRange;
}) {
	const bounds = computeLbRangeBounds(params.range);
	const baseWhere = and(
		eq(scrobbles.actorId, params.actorId),
		inArray(scrobbles.visibility, params.visibilities),
		gte(scrobbles.listenedAt, bounds.fromDate),
		lte(scrobbles.listenedAt, bounds.toDate)
	);
	const dayExpr = sql<string>`strftime('%Y-%m-%d', ${scrobbles.listenedAt} / 1000, 'unixepoch')`;
	const dowExpr = sql<number>`CAST(strftime('%w', ${scrobbles.listenedAt} / 1000, 'unixepoch') AS INTEGER)`;
	const hourExpr = sql<number>`CAST(strftime('%H', ${scrobbles.listenedAt} / 1000, 'unixepoch') AS INTEGER)`;

	const [dailyRows, dowRows, hourRows] = await Promise.all([
		db
			.select({ day: dayExpr.as('day'), count: sql<number>`count(*)`.as('cnt') })
			.from(scrobbles)
			.where(baseWhere)
			.groupBy(dayExpr)
			.orderBy(asc(dayExpr)),
		db
			.select({ dow: dowExpr.as('dow'), count: sql<number>`count(*)`.as('cnt') })
			.from(scrobbles)
			.where(baseWhere)
			.groupBy(dowExpr),
		db
			.select({ hour: hourExpr.as('hour'), count: sql<number>`count(*)`.as('cnt') })
			.from(scrobbles)
			.where(baseWhere)
			.groupBy(hourExpr)
	]);

	const dayOfWeek: Record<string, number> = {};
	const hourOfDay: Record<string, number> = {};
	for (const name of DOW_NAMES) dayOfWeek[name] = 0;
	for (let h = 0; h < 24; h += 1) hourOfDay[String(h)] = 0;

	let totalListenCount = 0;
	const dailyActivity: Array<{ day: string; listen_count: number }> = [];
	for (const row of dailyRows) {
		if (!row.day) continue;
		const c = Number(row.count);
		totalListenCount += c;
		dailyActivity.push({ day: row.day, listen_count: c });
	}
	for (const row of dowRows) {
		const idx = Number(row.dow);
		if (idx >= 0 && idx < DOW_NAMES.length) {
			dayOfWeek[DOW_NAMES[idx]] = Number(row.count);
		}
	}
	for (const row of hourRows) {
		const h = Number(row.hour);
		if (h >= 0 && h < 24) {
			hourOfDay[String(h)] = Number(row.count);
		}
	}

	return {
		payload: {
			daily_activity: dailyActivity,
			day_of_week: dayOfWeek,
			hour_of_day: hourOfDay,
			total_listen_count: totalListenCount
		}
	};
}

export async function getLbSitewideStats(params: {
	type: 'artists' | 'releases' | 'recordings';
	range: ListenBrainzRange;
	count: number;
	offset: number;
}) {
	const bounds = computeLbRangeBounds(params.range);
	const base = and(
		inArray(scrobbles.visibility, ['public']),
		gte(scrobbles.listenedAt, bounds.fromDate),
		lte(scrobbles.listenedAt, bounds.toDate)
	);

	if (params.type === 'artists') {
		const rows = await db
			.select({
				artistName: scrobbles.artistName,
				listenCount: sql<number>`count(*)`.as('listen_count')
			})
			.from(scrobbles)
			.where(base)
			.groupBy(scrobbles.normalizedArtistKey)
			.orderBy(desc(sql`count(*)`), asc(scrobbles.artistName))
			.limit(params.count)
			.offset(params.offset);
		return {
			payload: {
				artists: rows.map((r) => ({
					artist_name: r.artistName,
					listen_count: Number(r.listenCount)
				})),
				count: rows.length,
				offset: params.offset,
				range: params.range
			}
		};
	}

	if (params.type === 'releases') {
		const rows = await db
			.select({
				releaseId: releases.id,
				releaseName: releases.albumName,
				artistName: releases.artistName,
				listenCount: sql<number>`count(*)`.as('listen_count')
			})
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(base)
			.groupBy(releases.id)
			.orderBy(desc(sql`count(*)`), asc(releases.albumName))
			.limit(params.count)
			.offset(params.offset);
		return {
			payload: {
				releases: rows.map((r) => ({
					release_name: r.releaseName,
					artist_name: r.artistName,
					listen_count: Number(r.listenCount)
				})),
				count: rows.length,
				offset: params.offset,
				range: params.range
			}
		};
	}

	const rows = await db
		.select({
			trackName: scrobbles.trackName,
			artistName: scrobbles.artistName,
			listenCount: sql<number>`count(*)`.as('listen_count')
		})
		.from(scrobbles)
		.where(base)
		.groupBy(scrobbles.normalizedTrackKey)
		.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
		.limit(params.count)
		.offset(params.offset);

	return {
		payload: {
			recordings: rows.map((r) => ({
				track_name: r.trackName,
				artist_name: r.artistName,
				listen_count: Number(r.listenCount)
			})),
			count: rows.length,
			offset: params.offset,
			range: params.range
		}
	};
}
