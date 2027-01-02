import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { db } from './db';
import {
	actors,
	localAccounts,
	obsessions,
	releases,
	scrobbles,
	trackFeedback,
	userTags
} from './db/schema';
import { normalizeAlbumKey, normalizeKeyPart, normalizeTrackKey } from './metadata';
import { parseAccountPrefs } from './scheduler';
import {
	getActorCalendarMonths,
	getProfileChartPage,
	type CalendarMonthEntry,
	type ProfileChartCategory,
	type ProfileChartPageResult
} from './scrobble';
import { getActorTagCloud } from './tags';
import { broadcastActorUpdate } from './federation';
import { getStatsPeriodSince, type StatsPeriod } from '#lib/stats-period';
import { albumHref, artistHref, trackHref } from '#lib/entity-urls';

const DAY_MS = 24 * 60 * 60 * 1000;
const ALL_VISIBILITIES = ['public', 'unlisted', 'followers'] as const;
const PUBLIC_VISIBILITIES = ['public', 'unlisted'] as const;
const PUBLIC_ONLY_VISIBILITIES = ['public'] as const;

export function parseTzOffsetMinutes(raw: unknown): number {
	let num: number;
	if (typeof raw === 'number') num = raw;
	else if (typeof raw === 'string') num = Number.parseInt(raw, 10);
	else num = 0;
	if (!Number.isFinite(num)) return 0;
	return Math.max(-840, Math.min(840, Math.trunc(num)));
}

/* -------------------------------------------------------------------------- */
/* Rank deltas                                                                */
/* -------------------------------------------------------------------------- */

export interface RankDeltaFields {
	rank: number;
	prev_rank: number | null;
	rank_delta: number | null;
	prev_plays: number;
	play_delta: number;
	is_new: boolean;
}

type ChartItem = ProfileChartPageResult['items'][number];

export type ProfileChartPageWithDeltas = Omit<ProfileChartPageResult, 'items'> & {
	items: Array<ChartItem & Partial<RankDeltaFields>>;
};

function chartItemKey(category: ProfileChartCategory, item: ChartItem): string {
	if (category === 'artists') return normalizeKeyPart((item as { artistName: string }).artistName);
	if (category === 'albums') return (item as { releaseId: string }).releaseId;
	return (item as { normalizedTrackKey: string }).normalizedTrackKey;
}

function chartItemPlayCount(item: ChartItem): number {
	return Number((item as { playCount: number }).playCount ?? 0);
}

async function getPreviousChartRanks(params: {
	actorId: string;
	category: ProfileChartCategory;
	from: Date;
	to: Date;
	includeFollowersOnly: boolean;
	limit: number;
}): Promise<Map<string, { rank: number; plays: number }>> {
	const allowed = params.includeFollowersOnly ? ALL_VISIBILITIES : PUBLIC_VISIBILITIES;
	const base = and(
		eq(scrobbles.actorId, params.actorId),
		inArray(scrobbles.visibility, [...allowed]),
		gte(scrobbles.listenedAt, params.from),
		lt(scrobbles.listenedAt, params.to)
	);
	const map = new Map<string, { rank: number; plays: number }>();

	if (params.category === 'artists') {
		const rows = await db
			.select({
				normalizedArtistKey: scrobbles.normalizedArtistKey,
				artistName: scrobbles.artistName,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.where(base)
			.groupBy(scrobbles.normalizedArtistKey)
			.orderBy(desc(sql`count(*)`), asc(scrobbles.artistName))
			.limit(params.limit);
		rows.forEach((row, idx) => {
			map.set(row.normalizedArtistKey || normalizeKeyPart(row.artistName), {
				rank: idx + 1,
				plays: Number(row.plays)
			});
		});
		return map;
	}

	if (params.category === 'albums') {
		const rows = await db
			.select({
				releaseId: releases.id,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(base, isNotNull(scrobbles.releaseId)))
			.groupBy(releases.id)
			.orderBy(desc(sql`count(*)`), asc(releases.albumName))
			.limit(params.limit);
		rows.forEach((row, idx) => {
			map.set(row.releaseId, { rank: idx + 1, plays: Number(row.plays) });
		});
		return map;
	}

	const rows = await db
		.select({
			normalizedTrackKey: scrobbles.normalizedTrackKey,
			plays: sql<number>`count(*)`.as('plays')
		})
		.from(scrobbles)
		.where(base)
		.groupBy(scrobbles.normalizedTrackKey)
		.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
		.limit(params.limit);
	rows.forEach((row, idx) => {
		map.set(row.normalizedTrackKey, { rank: idx + 1, plays: Number(row.plays) });
	});
	return map;
}

export async function getProfileChartPageWithDeltas(
	actorId: string,
	options: {
		category: ProfileChartCategory;
		period?: StatsPeriod;
		page?: number;
		pageSize?: number;
		includeFollowersOnly?: boolean;
		includeDeltas?: boolean;
		now?: Date;
	}
): Promise<ProfileChartPageWithDeltas> {
	const page = await getProfileChartPage(actorId, {
		category: options.category,
		period: options.period,
		page: options.page,
		pageSize: options.pageSize,
		includeFollowersOnly: options.includeFollowersOnly
	});

	const period = options.period ?? '7d';
	const now = options.now ?? new Date();
	const since = getStatsPeriodSince(period, now);

	if (!options.includeDeltas || period === 'all' || !since) {
		return {
			...page,
			items: page.items.map((item) => ({
				...item,
				prev_rank: null,
				rank_delta: null,
				prev_plays: 0,
				play_delta: 0,
				is_new: false
			}))
		};
	}

	const duration = now.getTime() - since.getTime();
	const prevFrom = new Date(since.getTime() - duration);
	const prevTo = since;

	// Fetch enough preceding-window rows to cover the current page's rank depth
	const maxRankNeeded = (options.page ?? 1) * (options.pageSize ?? 25);
	const prevRanks = await getPreviousChartRanks({
		actorId,
		category: options.category,
		from: prevFrom,
		to: prevTo,
		includeFollowersOnly: Boolean(options.includeFollowersOnly),
		limit: Math.max(50, maxRankNeeded)
	});

	const items = page.items.map((item) => {
		const rank = Number((item as { rank: number }).rank);
		const plays = chartItemPlayCount(item);
		const prev = prevRanks.get(chartItemKey(options.category, item)) ?? null;
		const prevRank = prev?.rank ?? null;
		const prevPlays = prev?.plays ?? 0;
		return {
			...item,
			rank,
			prev_rank: prevRank,
			rank_delta: prevRank === null ? null : prevRank - rank,
			prev_plays: prevPlays,
			play_delta: plays - prevPlays,
			is_new: prevRank === null && plays > 0
		};
	});

	return { ...page, items };
}

/* -------------------------------------------------------------------------- */
/* Listening activity: timeline, clock heatmaps, discovery                    */
/* -------------------------------------------------------------------------- */

export interface TimelineBucket {
	key: string;
	label: string;
	from: string;
	to: string;
	count: number;
}

/**
 * Distinct entity discovery statistics for a listening window.
 *
 * For bounded windows (`since !== null`), `total_artists`, `total_albums`, and
 * `total_tracks` count distinct entities played within that window rather than
 * across all-time history, so `artist_discovery_pct` reflects the share of
 * artists heard during the selected period that were first played in it.
 * For all-time windows (`since === null`), every distinct entity is counted as
 * both `total_*` and `new_*`.
 */
export interface DiscoveryStats {
	new_artists: number;
	total_artists: number;
	new_albums: number;
	total_albums: number;
	new_tracks: number;
	total_tracks: number;
	artist_discovery_pct: number;
}

export interface ActivityResponse {
	period: StatsPeriod;
	tz_offset_minutes: number;
	total_scrobbles: number;
	timeline: TimelineBucket[];
	hour_of_day: number[];
	day_of_week: number[];
	discovery: DiscoveryStats;
	calendar_months: CalendarMonthEntry[];
}

function pad2(n: number): string {
	return n < 10 ? `0${n}` : String(n);
}

function localDateParts(
	ms: number,
	tzOffsetMinutes: number
): {
	year: number;
	month: number;
	day: number;
	hour: number;
	dow: number;
	dayKey: string;
} {
	const d = new Date(ms + tzOffsetMinutes * 60_000);
	const year = d.getUTCFullYear();
	const month = d.getUTCMonth() + 1;
	const day = d.getUTCDate();
	return {
		year,
		month,
		day,
		hour: d.getUTCHours(),
		dow: d.getUTCDay(),
		dayKey: `${year}-${pad2(month)}-${pad2(day)}`
	};
}

const MONTH_SHORT = [
	'Jan',
	'Feb',
	'Mar',
	'Apr',
	'May',
	'Jun',
	'Jul',
	'Aug',
	'Sep',
	'Oct',
	'Nov',
	'Dec'
];

export function buildTimelineBuckets(
	timestampsMs: number[],
	params: { period: StatsPeriod; tzOffsetMinutes: number; now: Date }
): TimelineBucket[] {
	const { period, tzOffsetMinutes, now } = params;
	const since = getStatsPeriodSince(period, now);
	const bucketByMonth = period === '180d' || period === '1y' || period === 'all';

	const buckets = new Map<
		string,
		{ key: string; label: string; from: string; to: string; count: number }
	>();

	const ensureBucket = (ms: number) => {
		const parts = localDateParts(ms, tzOffsetMinutes);
		if (bucketByMonth) {
			const key = `${parts.year}-${pad2(parts.month)}`;
			if (!buckets.has(key)) {
				buckets.set(key, {
					key,
					label: `${MONTH_SHORT[parts.month - 1]} ${parts.year}`,
					from: key,
					to: key,
					count: 0
				});
			}
			return buckets.get(key)!;
		}
		const key = parts.dayKey;
		if (!buckets.has(key)) {
			buckets.set(key, {
				key,
				label: `${MONTH_SHORT[parts.month - 1]} ${parts.day}`,
				from: key,
				to: key,
				count: 0
			});
		}
		return buckets.get(key)!;
	};

	for (const ms of timestampsMs) {
		ensureBucket(ms).count += 1;
	}

	// Fill empty buckets so the timeline is contiguous for chart rendering
	if (since && timestampsMs.length > 0) {
		const start = since.getTime();
		const end = now.getTime();
		if (bucketByMonth) {
			const startParts = localDateParts(start, tzOffsetMinutes);
			let year = startParts.year;
			let month = startParts.month;
			const endParts = localDateParts(end, tzOffsetMinutes);
			let guard = 0;
			while (
				(year < endParts.year || (year === endParts.year && month <= endParts.month)) &&
				guard < 400
			) {
				const key = `${year}-${pad2(month)}`;
				if (!buckets.has(key)) {
					buckets.set(key, {
						key,
						label: `${MONTH_SHORT[month - 1]} ${year}`,
						from: key,
						to: key,
						count: 0
					});
				}
				month += 1;
				if (month > 12) {
					month = 1;
					year += 1;
				}
				guard += 1;
			}
		} else {
			// Start at local midnight of `since`
			const startParts = localDateParts(start, tzOffsetMinutes);
			let cursor = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
			const endParts = localDateParts(end, tzOffsetMinutes);
			const endDay = Date.UTC(endParts.year, endParts.month - 1, endParts.day);
			let guard = 0;
			while (cursor <= endDay && guard < 400) {
				const key = `${new Date(cursor).getUTCFullYear()}-${pad2(new Date(cursor).getUTCMonth() + 1)}-${pad2(new Date(cursor).getUTCDate())}`;
				if (!buckets.has(key)) {
					const d = new Date(cursor);
					buckets.set(key, {
						key,
						label: `${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCDate()}`,
						from: key,
						to: key,
						count: 0
					});
				}
				cursor += DAY_MS;
				guard += 1;
			}
		}
	}

	return [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function buildTimelineBucketsFromDayCounts(
	dayCounts: Array<{ dayNum: number; count: number }>,
	params: { period: StatsPeriod; tzOffsetMinutes: number; now: Date }
): TimelineBucket[] {
	const { period, tzOffsetMinutes, now } = params;
	const since = getStatsPeriodSince(period, now);
	const bucketByMonth = period === '180d' || period === '1y' || period === 'all';

	const buckets = new Map<string, TimelineBucket>();
	let totalCount = 0;

	for (const { dayNum, count } of dayCounts) {
		if (count <= 0) continue;
		totalCount += count;
		const d = new Date(dayNum * DAY_MS);
		const year = d.getUTCFullYear();
		const month = d.getUTCMonth() + 1;
		const day = d.getUTCDate();

		if (bucketByMonth) {
			const key = `${year}-${pad2(month)}`;
			const existing = buckets.get(key);
			if (existing) {
				existing.count += count;
			} else {
				buckets.set(key, {
					key,
					label: `${MONTH_SHORT[month - 1]} ${year}`,
					from: key,
					to: key,
					count
				});
			}
		} else {
			const key = `${year}-${pad2(month)}-${pad2(day)}`;
			const existing = buckets.get(key);
			if (existing) {
				existing.count += count;
			} else {
				buckets.set(key, {
					key,
					label: `${MONTH_SHORT[month - 1]} ${day}`,
					from: key,
					to: key,
					count
				});
			}
		}
	}

	// Fill empty buckets so the timeline is contiguous for chart rendering
	if (since && totalCount > 0) {
		const start = since.getTime();
		const end = now.getTime();
		if (bucketByMonth) {
			const startParts = localDateParts(start, tzOffsetMinutes);
			let year = startParts.year;
			let month = startParts.month;
			const endParts = localDateParts(end, tzOffsetMinutes);
			let guard = 0;
			while (
				(year < endParts.year || (year === endParts.year && month <= endParts.month)) &&
				guard < 400
			) {
				const key = `${year}-${pad2(month)}`;
				if (!buckets.has(key)) {
					buckets.set(key, {
						key,
						label: `${MONTH_SHORT[month - 1]} ${year}`,
						from: key,
						to: key,
						count: 0
					});
				}
				month += 1;
				if (month > 12) {
					month = 1;
					year += 1;
				}
				guard += 1;
			}
		} else {
			// Start at local midnight of `since`
			const startParts = localDateParts(start, tzOffsetMinutes);
			let cursor = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
			const endParts = localDateParts(end, tzOffsetMinutes);
			const endDay = Date.UTC(endParts.year, endParts.month - 1, endParts.day);
			let guard = 0;
			while (cursor <= endDay && guard < 400) {
				const d = new Date(cursor);
				const key = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
				if (!buckets.has(key)) {
					buckets.set(key, {
						key,
						label: `${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCDate()}`,
						from: key,
						to: key,
						count: 0
					});
				}
				cursor += DAY_MS;
				guard += 1;
			}
		}
	}

	return [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key));
}

async function computeDiscovery(params: {
	actorId: string;
	since: Date | null;
	until?: Date | null;
	includeFollowersOnly: boolean;
}): Promise<DiscoveryStats> {
	const allowed = params.includeFollowersOnly ? ALL_VISIBILITIES : PUBLIC_VISIBILITIES;

	if (params.since === null) {
		const [artistRow] = await db
			.select({ total: sql<number>`count(distinct ${scrobbles.normalizedArtistKey})`.as('total') })
			.from(scrobbles)
			.where(
				and(
					eq(scrobbles.actorId, params.actorId),
					inArray(scrobbles.visibility, [...allowed]),
					sql`trim(${scrobbles.normalizedArtistKey}) != ''`
				)
			);

		const [albumRow] = await db
			.select({ total: sql<number>`count(distinct ${scrobbles.releaseId})`.as('total') })
			.from(scrobbles)
			.where(
				and(
					eq(scrobbles.actorId, params.actorId),
					inArray(scrobbles.visibility, [...allowed]),
					isNotNull(scrobbles.releaseId)
				)
			);

		const [trackRow] = await db
			.select({ total: sql<number>`count(distinct ${scrobbles.normalizedTrackKey})`.as('total') })
			.from(scrobbles)
			.where(
				and(
					eq(scrobbles.actorId, params.actorId),
					inArray(scrobbles.visibility, [...allowed]),
					sql`${scrobbles.normalizedTrackKey} != ''`
				)
			);

		const totalArtists = Number(artistRow?.total ?? 0);
		const totalAlbums = Number(albumRow?.total ?? 0);
		const totalTracks = Number(trackRow?.total ?? 0);

		return {
			new_artists: totalArtists,
			total_artists: totalArtists,
			new_albums: totalAlbums,
			total_albums: totalAlbums,
			new_tracks: totalTracks,
			total_tracks: totalTracks,
			artist_discovery_pct: totalArtists > 0 ? 100 : 0
		};
	}

	const visibilityList = sql.join(
		allowed.map((v) => sql`${v}`),
		sql`, `
	);
	const sinceMs = params.since.getTime();
	const untilClause = params.until ? sql`AND listened_at < ${params.until.getTime()}` : sql``;

	const artistRow = db.get<{ total: number; fresh: number }>(sql`
		SELECT
			COUNT(*) AS total,
			COALESCE(SUM(CASE WHEN NOT EXISTS (
				SELECT 1 FROM scrobbles prev
				WHERE prev.actor_id = ${params.actorId}
					AND prev.visibility IN (${visibilityList})
					AND prev.normalized_artist_key = cur.key
					AND prev.listened_at < ${sinceMs}
			) THEN 1 ELSE 0 END), 0) AS fresh
		FROM (
			SELECT DISTINCT normalized_artist_key AS key
			FROM scrobbles INDEXED BY scrobbles_actor_vis_time_idx
			WHERE actor_id = ${params.actorId}
				AND visibility IN (${visibilityList})
				AND listened_at >= ${sinceMs}
				${untilClause}
				AND trim(normalized_artist_key) != ''
		) cur
	`);

	const albumRow = db.get<{ total: number; fresh: number }>(sql`
		SELECT
			COUNT(*) AS total,
			COALESCE(SUM(CASE WHEN NOT EXISTS (
				SELECT 1 FROM scrobbles prev
				WHERE prev.actor_id = ${params.actorId}
					AND prev.visibility IN (${visibilityList})
					AND prev.release_id = cur.key
					AND prev.listened_at < ${sinceMs}
			) THEN 1 ELSE 0 END), 0) AS fresh
		FROM (
			SELECT DISTINCT release_id AS key
			FROM scrobbles INDEXED BY scrobbles_actor_vis_time_idx
			WHERE actor_id = ${params.actorId}
				AND visibility IN (${visibilityList})
				AND listened_at >= ${sinceMs}
				${untilClause}
				AND release_id IS NOT NULL
		) cur
	`);

	const trackRow = db.get<{ total: number; fresh: number }>(sql`
		SELECT
			COUNT(*) AS total,
			COALESCE(SUM(CASE WHEN NOT EXISTS (
				SELECT 1 FROM scrobbles prev
				WHERE prev.actor_id = ${params.actorId}
					AND prev.visibility IN (${visibilityList})
					AND prev.normalized_track_key = cur.key
					AND prev.listened_at < ${sinceMs}
			) THEN 1 ELSE 0 END), 0) AS fresh
		FROM (
			SELECT DISTINCT normalized_track_key AS key
			FROM scrobbles INDEXED BY scrobbles_actor_vis_time_idx
			WHERE actor_id = ${params.actorId}
				AND visibility IN (${visibilityList})
				AND listened_at >= ${sinceMs}
				${untilClause}
				AND normalized_track_key != ''
		) cur
	`);

	const totalArtists = Number(artistRow?.total ?? 0);
	const newArtists = Number(artistRow?.fresh ?? 0);
	const totalAlbums = Number(albumRow?.total ?? 0);
	const newAlbums = Number(albumRow?.fresh ?? 0);
	const totalTracks = Number(trackRow?.total ?? 0);
	const newTracks = Number(trackRow?.fresh ?? 0);

	return {
		new_artists: newArtists,
		total_artists: totalArtists,
		new_albums: newAlbums,
		total_albums: totalAlbums,
		new_tracks: newTracks,
		total_tracks: totalTracks,
		artist_discovery_pct: totalArtists > 0 ? Math.round((newArtists / totalArtists) * 100) : 0
	};
}

export async function getActorActivity(
	actorId: string,
	options: {
		period?: StatsPeriod;
		tzOffsetMinutes?: number;
		includeFollowersOnly?: boolean;
		now?: Date;
	}
): Promise<ActivityResponse> {
	const period = options.period ?? '30d';
	const tzOffsetMinutes = parseTzOffsetMinutes(options.tzOffsetMinutes ?? 0);
	const now = options.now ?? new Date();
	const since = getStatsPeriodSince(period, now);
	const allowed = options.includeFollowersOnly ? ALL_VISIBILITIES : PUBLIC_VISIBILITIES;
	const offsetMs = tzOffsetMinutes * 60_000;
	const visibilityList = sql.join(
		allowed.map((v) => sql`${v}`),
		sql`, `
	);
	const sinceClause = since ? sql`AND listened_at >= ${since.getTime()}` : sql``;

	const clockRows = db.all<{ hour: number; dow: number; cnt: number }>(sql`
		SELECT
			((((listened_at + CAST(${offsetMs} AS INTEGER)) / 3600000) % 24) + 24) % 24 AS hour,
			(((((listened_at + CAST(${offsetMs} AS INTEGER)) / 86400000) + 4) % 7) + 7) % 7 AS dow,
			COUNT(*) AS cnt
		FROM scrobbles
		WHERE actor_id = ${actorId}
			AND visibility IN (${visibilityList})
			${sinceClause}
		GROUP BY hour, dow
	`);

	const dayRows = db.all<{ day_num: number; cnt: number }>(sql`
		SELECT
			((listened_at + CAST(${offsetMs} AS INTEGER)) / 86400000) AS day_num,
			COUNT(*) AS cnt
		FROM scrobbles
		WHERE actor_id = ${actorId}
			AND visibility IN (${visibilityList})
			${sinceClause}
		GROUP BY day_num
		ORDER BY day_num ASC
	`);

	const [discovery, calendarMonths] = await Promise.all([
		computeDiscovery({
			actorId,
			since,
			includeFollowersOnly: Boolean(options.includeFollowersOnly)
		}),
		getActorCalendarMonths(actorId, Boolean(options.includeFollowersOnly))
	]);

	const hourOfDay = new Array<number>(24).fill(0);
	const dayOfWeek = new Array<number>(7).fill(0);
	let totalScrobbles = 0;

	for (const row of clockRows) {
		const cnt = Number(row.cnt);
		totalScrobbles += cnt;
		hourOfDay[Number(row.hour)] += cnt;
		dayOfWeek[Number(row.dow)] += cnt;
	}

	const dayCounts = dayRows.map((row) => ({
		dayNum: Number(row.day_num),
		count: Number(row.cnt)
	}));

	return {
		period,
		tz_offset_minutes: tzOffsetMinutes,
		total_scrobbles: totalScrobbles,
		timeline: buildTimelineBucketsFromDayCounts(dayCounts, { period, tzOffsetMinutes, now }),
		hour_of_day: hourOfDay,
		day_of_week: dayOfWeek,
		discovery,
		calendar_months: calendarMonths
	};
}

/* -------------------------------------------------------------------------- */
/* Reports: week / month / year                                               */
/* -------------------------------------------------------------------------- */

export type ReportPeriod = 'week' | 'month' | 'year';

export interface ReportWindow {
	period: ReportPeriod;
	ref: string;
	from: Date;
	to: Date;
}

export interface ReportWindowNavigation {
	period: ReportPeriod;
	currentRef: string;
	prevRef: string;
	nextRef: string | null;
	isCurrentPeriod: boolean;
}

function isoWeekStartUtc(year: number, week: number): Date {
	// ISO 8601 week 1 contains the first Thursday of the year
	const jan4 = new Date(Date.UTC(year, 0, 4));
	const jan4Dow = jan4.getUTCDay() === 0 ? 7 : jan4.getUTCDay();
	const week1Monday = new Date(jan4.getTime() - (jan4Dow - 1) * DAY_MS);
	return new Date(week1Monday.getTime() + (week - 1) * 7 * DAY_MS);
}

function isoWeekInfo(date: Date): { year: number; week: number } {
	const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
	const dayNum = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
	d.setUTCDate(d.getUTCDate() + 4 - dayNum);
	const isoYear = d.getUTCFullYear();
	const yearStart = new Date(Date.UTC(isoYear, 0, 1));
	const week = Math.ceil(((d.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
	return { year: isoYear, week };
}

export function parseReportWindow(
	rawPeriod: string | null | undefined,
	rawRef: string | null | undefined,
	now: Date = new Date()
): ReportWindow {
	const period: ReportPeriod =
		rawPeriod === 'month' ? 'month' : rawPeriod === 'year' ? 'year' : 'week';
	const ref = (rawRef ?? '').trim();

	if (period === 'week') {
		const match = /^(\d{4})-W(\d{1,2})$/.exec(ref);
		if (match) {
			const year = Number.parseInt(match[1], 10);
			const week = Number.parseInt(match[2], 10);
			if (year >= 1970 && year <= 9999 && week >= 1 && week <= 53) {
				const from = isoWeekStartUtc(year, week);
				const to = new Date(from.getTime() + 7 * DAY_MS);
				return { period, ref: `${year}-W${pad2(week)}`, from, to };
			}
		}
		const info = isoWeekInfo(now);
		const from = isoWeekStartUtc(info.year, info.week);
		return {
			period,
			ref: `${info.year}-W${pad2(info.week)}`,
			from,
			to: new Date(from.getTime() + 7 * DAY_MS)
		};
	}

	if (period === 'month') {
		const match = /^(\d{4})-(\d{2})$/.exec(ref);
		if (match) {
			const year = Number.parseInt(match[1], 10);
			const month = Number.parseInt(match[2], 10);
			if (year >= 1970 && year <= 9999 && month >= 1 && month <= 12) {
				return {
					period,
					ref: `${year}-${pad2(month)}`,
					from: new Date(Date.UTC(year, month - 1, 1)),
					to: new Date(Date.UTC(year, month, 1))
				};
			}
		}
		const year = now.getUTCFullYear();
		const month = now.getUTCMonth() + 1;
		return {
			period,
			ref: `${year}-${pad2(month)}`,
			from: new Date(Date.UTC(year, month - 1, 1)),
			to: new Date(Date.UTC(year, month, 1))
		};
	}

	const match = /^(\d{4})$/.exec(ref);
	if (match) {
		const year = Number.parseInt(match[1], 10);
		if (year >= 1970 && year <= 9999) {
			return {
				period,
				ref: String(year),
				from: new Date(Date.UTC(year, 0, 1)),
				to: new Date(Date.UTC(year + 1, 0, 1))
			};
		}
	}
	const year = now.getUTCFullYear();
	return {
		period,
		ref: String(year),
		from: new Date(Date.UTC(year, 0, 1)),
		to: new Date(Date.UTC(year + 1, 0, 1))
	};
}

export function getReportWindowNavigation(
	rawPeriod: string | null | undefined,
	rawRef: string | null | undefined,
	now: Date = new Date()
): ReportWindowNavigation {
	const window = parseReportWindow(rawPeriod, rawRef, now);
	const current = parseReportWindow(window.period, null, now);
	const isCurrentPeriod = window.from.getTime() === current.from.getTime();
	const canGoNext = window.from.getTime() < current.from.getTime();

	if (window.period === 'week') {
		const prevInfo = isoWeekInfo(new Date(window.from.getTime() - 7 * DAY_MS));
		const nextInfo = isoWeekInfo(window.to);
		return {
			period: window.period,
			currentRef: current.ref,
			prevRef: `${prevInfo.year}-W${pad2(prevInfo.week)}`,
			nextRef: canGoNext ? `${nextInfo.year}-W${pad2(nextInfo.week)}` : null,
			isCurrentPeriod
		};
	}

	if (window.period === 'month') {
		const year = window.from.getUTCFullYear();
		const month = window.from.getUTCMonth() + 1;
		const prevDate = new Date(Date.UTC(year, month - 2, 1));
		const nextDate = new Date(Date.UTC(year, month, 1));
		return {
			period: window.period,
			currentRef: current.ref,
			prevRef: `${prevDate.getUTCFullYear()}-${pad2(prevDate.getUTCMonth() + 1)}`,
			nextRef: canGoNext
				? `${nextDate.getUTCFullYear()}-${pad2(nextDate.getUTCMonth() + 1)}`
				: null,
			isCurrentPeriod
		};
	}

	const year = window.from.getUTCFullYear();
	return {
		period: window.period,
		currentRef: current.ref,
		prevRef: String(year - 1),
		nextRef: canGoNext ? String(year + 1) : null,
		isCurrentPeriod
	};
}

export interface ReportTopArtist {
	artist: string;
	plays: number;
	url: string;
}

export interface ReportTopAlbum {
	release_id: string;
	artist: string;
	album: string;
	cover_url: string | null;
	plays: number;
	url: string;
}

export interface ReportTopTrack {
	artist: string;
	track: string;
	album: string;
	plays: number;
	url: string;
}

export interface ReportTopTag {
	tag: string;
	count: number;
}

export interface ActorReportResponse {
	period: ReportPeriod;
	ref: string;
	from_iso: string;
	to_iso: string;
	tz_offset_minutes: number;
	total_scrobbles: number;
	prev_total_scrobbles: number;
	total_duration_ms: number;
	active_days: number;
	longest_streak_days: number;
	peak_hour_utc: number | null;
	peak_day_of_week: number | null;
	peak_hour_local: number | null;
	peak_day_of_week_local: number | null;
	hour_of_day: number[];
	day_of_week: number[];
	discovery: DiscoveryStats;
	top_artists: ReportTopArtist[];
	top_albums: ReportTopAlbum[];
	top_tracks: ReportTopTrack[];
	top_tags: ReportTopTag[];
	timeline: TimelineBucket[];
}

export async function getActorReport(
	actorId: string,
	options: {
		period?: string | null;
		ref?: string | null;
		tzOffsetMinutes?: number;
		includeFollowersOnly?: boolean;
		now?: Date;
	}
): Promise<ActorReportResponse> {
	const now = options.now ?? new Date();
	const window = parseReportWindow(options.period, options.ref, now);
	const tzOffsetMinutes = parseTzOffsetMinutes(options.tzOffsetMinutes ?? 0);
	const allowed = options.includeFollowersOnly ? ALL_VISIBILITIES : PUBLIC_VISIBILITIES;

	const windowMs = window.to.getTime() - window.from.getTime();
	const prevFrom = new Date(window.from.getTime() - windowMs);
	const prevTo = window.from;

	const baseScope = and(
		eq(scrobbles.actorId, actorId),
		inArray(scrobbles.visibility, [...allowed])
	);
	const currentWhere = and(
		baseScope,
		gte(scrobbles.listenedAt, window.from),
		lt(scrobbles.listenedAt, window.to)
	);
	const prevWhere = and(
		baseScope,
		gte(scrobbles.listenedAt, prevFrom),
		lt(scrobbles.listenedAt, prevTo)
	);

	const offsetMs = tzOffsetMinutes * 60_000;
	const visibilityList = sql.join(
		allowed.map((v) => sql`${v}`),
		sql`, `
	);
	const fromMs = window.from.getTime();
	const toMs = window.to.getTime();

	const dayRows = db.all<{ day_num: number; cnt: number; duration_ms: number }>(sql`
		SELECT
			((listened_at + CAST(${offsetMs} AS INTEGER)) / 86400000) AS day_num,
			COUNT(*) AS cnt,
			COALESCE(SUM(CASE WHEN duration_ms > 0 THEN duration_ms ELSE 0 END), 0) AS duration_ms
		FROM scrobbles
		WHERE actor_id = ${actorId}
			AND visibility IN (${visibilityList})
			AND listened_at >= ${fromMs}
			AND listened_at < ${toMs}
		GROUP BY day_num
		ORDER BY day_num ASC
	`);

	const hourUtc = new Array<number>(24).fill(0);
	const dowUtc = new Array<number>(7).fill(0);
	const hourLocal = new Array<number>(24).fill(0);
	const dowLocal = new Array<number>(7).fill(0);

	if (tzOffsetMinutes === 0) {
		const clockRows = db.all<{ hour: number; dow: number; cnt: number }>(sql`
			SELECT
				(((listened_at / 3600000) % 24) + 24) % 24 AS hour,
				((((listened_at / 86400000) + 4) % 7) + 7) % 7 AS dow,
				COUNT(*) AS cnt
			FROM scrobbles
			WHERE actor_id = ${actorId}
				AND visibility IN (${visibilityList})
				AND listened_at >= ${fromMs}
				AND listened_at < ${toMs}
			GROUP BY hour, dow
		`);
		for (const row of clockRows) {
			const cnt = Number(row.cnt);
			const hour = Number(row.hour);
			const dow = Number(row.dow);
			hourUtc[hour] += cnt;
			dowUtc[dow] += cnt;
			hourLocal[hour] += cnt;
			dowLocal[dow] += cnt;
		}
	} else {
		const clockRows = db.all<{
			utc_hour: number;
			utc_dow: number;
			local_hour: number;
			local_dow: number;
			cnt: number;
		}>(sql`
			SELECT
				(((listened_at / 3600000) % 24) + 24) % 24 AS utc_hour,
				((((listened_at / 86400000) + 4) % 7) + 7) % 7 AS utc_dow,
				((((listened_at + CAST(${offsetMs} AS INTEGER)) / 3600000) % 24) + 24) % 24 AS local_hour,
				(((((listened_at + CAST(${offsetMs} AS INTEGER)) / 86400000) + 4) % 7) + 7) % 7 AS local_dow,
				COUNT(*) AS cnt
			FROM scrobbles
			WHERE actor_id = ${actorId}
				AND visibility IN (${visibilityList})
				AND listened_at >= ${fromMs}
				AND listened_at < ${toMs}
			GROUP BY utc_hour, utc_dow, local_hour, local_dow
		`);
		for (const row of clockRows) {
			const cnt = Number(row.cnt);
			hourUtc[Number(row.utc_hour)] += cnt;
			dowUtc[Number(row.utc_dow)] += cnt;
			hourLocal[Number(row.local_hour)] += cnt;
			dowLocal[Number(row.local_dow)] += cnt;
		}
	}

	const [prevCountRow, topArtistRows, topAlbumRows, topTrackRows, tagCloud, discovery] =
		await Promise.all([
			db
				.select({ count: sql<number>`count(*)`.as('cnt') })
				.from(scrobbles)
				.where(prevWhere)
				.then((r) => Number(r[0]?.count ?? 0)),
			db
				.select({
					artistName: scrobbles.artistName,
					plays: sql<number>`count(*)`.as('plays')
				})
				.from(scrobbles)
				.where(currentWhere)
				.groupBy(scrobbles.normalizedArtistKey)
				.orderBy(desc(sql`count(*)`), asc(scrobbles.artistName))
				.limit(10),
			db
				.select({
					releaseId: releases.id,
					artistName: releases.artistName,
					albumName: releases.albumName,
					coverUrl: releases.coverUrl,
					plays: sql<number>`count(*)`.as('plays')
				})
				.from(scrobbles)
				.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(and(currentWhere, isNotNull(scrobbles.releaseId)))
				.groupBy(releases.id)
				.orderBy(desc(sql`count(*)`), asc(releases.albumName))
				.limit(10),
			db
				.select({
					normalizedTrackKey: scrobbles.normalizedTrackKey,
					trackName: scrobbles.trackName,
					artistName: scrobbles.artistName,
					albumName: sql<string>`min(${scrobbles.albumName})`.as('album_name'),
					plays: sql<number>`count(*)`.as('plays')
				})
				.from(scrobbles)
				.where(currentWhere)
				.groupBy(scrobbles.normalizedTrackKey)
				.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
				.limit(10),
			getActorTagCloud(actorId, {
				includeFollowersOnly: Boolean(options.includeFollowersOnly),
				limit: 10
			}),
			computeDiscovery({
				actorId,
				since: window.from,
				until: window.to,
				includeFollowersOnly: Boolean(options.includeFollowersOnly)
			})
		]);

	const argMax = (arr: number[]): number | null => {
		let bestIdx: number | null = null;
		let bestVal = 0;
		for (let i = 0; i < arr.length; i += 1) {
			if (arr[i] > bestVal) {
				bestVal = arr[i];
				bestIdx = i;
			}
		}
		return bestIdx;
	};

	// Totals, duration, active days, and longest streak across local calendar days
	let totalScrobbles = 0;
	let totalDurationMs = 0;
	let longestStreak = 0;
	let currentStreak = 0;
	let prevDayNum: number | null = null;
	const dayCounts: Array<{ dayNum: number; count: number }> = [];

	for (const row of dayRows) {
		const dayNum = Number(row.day_num);
		const cnt = Number(row.cnt);
		totalScrobbles += cnt;
		totalDurationMs += Number(row.duration_ms ?? 0);
		dayCounts.push({ dayNum, count: cnt });

		if (prevDayNum !== null && dayNum === prevDayNum + 1) {
			currentStreak += 1;
		} else {
			currentStreak = 1;
		}
		if (currentStreak > longestStreak) longestStreak = currentStreak;
		prevDayNum = dayNum;
	}

	return {
		period: window.period,
		ref: window.ref,
		from_iso: window.from.toISOString(),
		to_iso: window.to.toISOString(),
		tz_offset_minutes: tzOffsetMinutes,
		total_scrobbles: totalScrobbles,
		prev_total_scrobbles: prevCountRow,
		total_duration_ms: totalDurationMs,
		active_days: dayCounts.length,
		longest_streak_days: longestStreak,
		peak_hour_utc: argMax(hourUtc),
		peak_day_of_week: argMax(dowUtc),
		peak_hour_local: argMax(hourLocal),
		peak_day_of_week_local: argMax(dowLocal),
		hour_of_day: hourLocal,
		day_of_week: dowLocal,
		discovery,
		top_artists: topArtistRows.map((row) => ({
			artist: row.artistName,
			plays: Number(row.plays),
			url: artistHref(row.artistName)
		})),
		top_albums: topAlbumRows.map((row) => ({
			release_id: row.releaseId,
			artist: row.artistName,
			album: row.albumName,
			cover_url: row.coverUrl ?? null,
			plays: Number(row.plays),
			url: albumHref(row.artistName, row.albumName)
		})),
		top_tracks: topTrackRows.map((row) => ({
			artist: row.artistName,
			track: row.trackName,
			album: row.albumName,
			plays: Number(row.plays),
			url: trackHref(row.artistName, row.trackName)
		})),
		top_tags: tagCloud.tags.slice(0, 10).map((t) => ({ tag: t.tag, count: t.count })),
		timeline: buildTimelineBucketsFromDayCounts(dayCounts, {
			period: window.period === 'week' ? '7d' : window.period === 'month' ? '30d' : '1y',
			tzOffsetMinutes,
			now: window.to
		})
	};
}

/* -------------------------------------------------------------------------- */
/* Random picker                                                              */
/* -------------------------------------------------------------------------- */

export type RandomPickType = 'track' | 'album' | 'artist' | 'loved';

export interface RandomPickResult {
	type: RandomPickType;
	artist: string;
	track: string | null;
	album: string | null;
	release_id: string | null;
	cover_url: string | null;
	plays: number;
	last_listened_at: string;
	entity_url: string;
}

export function parseRandomPickType(raw: string | null | undefined): RandomPickType {
	if (raw === 'track' || raw === 'album' || raw === 'artist' || raw === 'loved') return raw;
	return 'track';
}

export async function pickRandomEntity(
	actorId: string,
	options: {
		type?: RandomPickType;
		period?: StatsPeriod;
		tag?: string | null;
		rng?: () => number;
		now?: Date;
	}
): Promise<RandomPickResult | null> {
	const type = options.type ?? 'track';
	const period = options.period ?? 'all';
	const now = options.now ?? new Date();
	const since = getStatsPeriodSince(period, now);
	const rawTag = options.tag?.trim().toLowerCase() ?? '';
	const normalizedTag = rawTag ? rawTag.replace(/[\s_-]+/g, '-') : '';

	const baseConditions = [
		eq(scrobbles.actorId, actorId),
		...(since ? [gte(scrobbles.listenedAt, since)] : [])
	];

	// Optional tag restriction: limit the pool to entities the actor tagged with normalizedTag
	let tagFilteredKeys: Set<string> | null = null;
	if (normalizedTag) {
		const tagRows = await db
			.select({
				entityType: userTags.entityType,
				normalizedEntityKey: userTags.normalizedEntityKey
			})
			.from(userTags)
			.where(and(eq(userTags.actorId, actorId), eq(userTags.normalizedTag, normalizedTag)));
		tagFilteredKeys = new Set(tagRows.map((r) => `${r.entityType}::${r.normalizedEntityKey}`));
		if (tagFilteredKeys.size === 0) return null;
	}

	const rng = options.rng ?? Math.random;

	if (type === 'loved') {
		let chosen: {
			normalizedTrackKey: string;
			trackName: string;
			artistName: string;
			albumName: string;
			releaseId: string | null;
			createdAt: Date;
		} | null;
		if (!tagFilteredKeys) {
			const [cntRow] = await db
				.select({ c: sql<number>`count(*)` })
				.from(trackFeedback)
				.where(and(eq(trackFeedback.actorId, actorId), eq(trackFeedback.score, 1)));
			const total = Number(cntRow?.c ?? 0);
			if (total === 0) return null;
			const pickOffset = Math.min(total - 1, Math.floor(rng() * total));
			chosen =
				(await db
					.select({
						normalizedTrackKey: trackFeedback.normalizedTrackKey,
						trackName: trackFeedback.trackName,
						artistName: trackFeedback.artistName,
						albumName: trackFeedback.albumName,
						releaseId: trackFeedback.releaseId,
						createdAt: trackFeedback.createdAt
					})
					.from(trackFeedback)
					.where(and(eq(trackFeedback.actorId, actorId), eq(trackFeedback.score, 1)))
					.orderBy(asc(trackFeedback.normalizedTrackKey))
					.limit(1)
					.offset(pickOffset)
					.then((r) => r[0] ?? null)) ?? null;
		} else {
			const rows = await db
				.select({
					normalizedTrackKey: trackFeedback.normalizedTrackKey,
					trackName: trackFeedback.trackName,
					artistName: trackFeedback.artistName,
					albumName: trackFeedback.albumName,
					releaseId: trackFeedback.releaseId,
					createdAt: trackFeedback.createdAt
				})
				.from(trackFeedback)
				.where(and(eq(trackFeedback.actorId, actorId), eq(trackFeedback.score, 1)));
			const pool = rows.filter(
				(r) =>
					tagFilteredKeys.has(`track::${r.normalizedTrackKey}`) ||
					tagFilteredKeys.has(`artist::${normalizeKeyPart(r.artistName)}`)
			);
			if (pool.length === 0) return null;
			chosen = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
		}
		if (!chosen) return null;
		let coverUrl: string | null = null;
		if (chosen.releaseId) {
			const rel = await db
				.select({ coverUrl: releases.coverUrl })
				.from(releases)
				.where(eq(releases.id, chosen.releaseId))
				.limit(1)
				.then((r) => r[0] ?? null);
			coverUrl = rel?.coverUrl ?? null;
		}
		const playStats = await db
			.select({
				plays: sql<number>`count(*)`.as('plays'),
				lastPlayed: sql<number>`max(${scrobbles.listenedAt})`.as('last_played')
			})
			.from(scrobbles)
			.where(
				and(
					eq(scrobbles.actorId, actorId),
					eq(scrobbles.normalizedTrackKey, chosen.normalizedTrackKey)
				)
			)
			.then((r) => r[0]);
		return {
			type,
			artist: chosen.artistName,
			track: chosen.trackName,
			album: chosen.albumName || null,
			release_id: chosen.releaseId ?? null,
			cover_url: coverUrl,
			plays: Number(playStats?.plays ?? 0),
			last_listened_at: playStats?.lastPlayed
				? new Date(Number(playStats.lastPlayed)).toISOString()
				: chosen.createdAt.toISOString(),
			entity_url: trackHref(chosen.artistName, chosen.trackName)
		};
	}

	if (type === 'artist') {
		let chosen: {
			normalizedArtistKey: string;
			artistName: string;
			plays: number;
			lastPlayed: number;
		} | null;
		if (!tagFilteredKeys) {
			const [cntRow] = await db
				.select({ c: sql<number>`count(distinct ${scrobbles.normalizedArtistKey})` })
				.from(scrobbles)
				.where(and(...baseConditions));
			const total = Number(cntRow?.c ?? 0);
			if (total === 0) return null;
			const pickOffset = Math.min(total - 1, Math.floor(rng() * total));
			chosen =
				(await db
					.select({
						normalizedArtistKey: scrobbles.normalizedArtistKey,
						artistName: scrobbles.artistName,
						plays: sql<number>`count(*)`.as('plays'),
						lastPlayed: sql<number>`max(${scrobbles.listenedAt})`.as('last_played')
					})
					.from(scrobbles)
					.where(and(...baseConditions))
					.groupBy(scrobbles.normalizedArtistKey)
					.orderBy(asc(scrobbles.normalizedArtistKey))
					.limit(1)
					.offset(pickOffset)
					.then((r) => r[0] ?? null)) ?? null;
		} else {
			const rows = await db
				.select({
					normalizedArtistKey: scrobbles.normalizedArtistKey,
					artistName: scrobbles.artistName,
					plays: sql<number>`count(*)`.as('plays'),
					lastPlayed: sql<number>`max(${scrobbles.listenedAt})`.as('last_played')
				})
				.from(scrobbles)
				.where(and(...baseConditions))
				.groupBy(scrobbles.normalizedArtistKey);
			const pool = rows.filter((r) =>
				tagFilteredKeys.has(`artist::${r.normalizedArtistKey || normalizeKeyPart(r.artistName)}`)
			);
			if (pool.length === 0) return null;
			chosen = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
		}
		if (!chosen) return null;
		const coverRow = await db
			.select({ coverUrl: releases.coverUrl })
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(
				and(
					eq(scrobbles.actorId, actorId),
					eq(scrobbles.normalizedArtistKey, chosen.normalizedArtistKey)
				)
			)
			.orderBy(desc(scrobbles.listenedAt))
			.limit(1)
			.then((r) => r[0] ?? null);
		return {
			type,
			artist: chosen.artistName,
			track: null,
			album: null,
			release_id: null,
			cover_url: coverRow?.coverUrl ?? null,
			plays: Number(chosen.plays),
			last_listened_at: new Date(Number(chosen.lastPlayed)).toISOString(),
			entity_url: artistHref(chosen.artistName)
		};
	}

	if (type === 'album') {
		let chosen: {
			releaseId: string;
			artistName: string;
			albumName: string;
			coverUrl: string | null;
			plays: number;
			lastPlayed: number;
		} | null;
		if (!tagFilteredKeys) {
			const [cntRow] = await db
				.select({ c: sql<number>`count(distinct ${scrobbles.releaseId})` })
				.from(scrobbles)
				.where(and(...baseConditions, isNotNull(scrobbles.releaseId)));
			const total = Number(cntRow?.c ?? 0);
			if (total === 0) return null;
			const pickOffset = Math.min(total - 1, Math.floor(rng() * total));
			chosen =
				(await db
					.select({
						releaseId: releases.id,
						artistName: releases.artistName,
						albumName: releases.albumName,
						coverUrl: releases.coverUrl,
						plays: sql<number>`count(*)`.as('plays'),
						lastPlayed: sql<number>`max(${scrobbles.listenedAt})`.as('last_played')
					})
					.from(scrobbles)
					.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
					.where(and(...baseConditions, isNotNull(scrobbles.releaseId)))
					.groupBy(releases.id)
					.orderBy(asc(releases.id))
					.limit(1)
					.offset(pickOffset)
					.then((r) => r[0] ?? null)) ?? null;
		} else {
			const rows = await db
				.select({
					releaseId: releases.id,
					artistName: releases.artistName,
					albumName: releases.albumName,
					coverUrl: releases.coverUrl,
					plays: sql<number>`count(*)`.as('plays'),
					lastPlayed: sql<number>`max(${scrobbles.listenedAt})`.as('last_played')
				})
				.from(scrobbles)
				.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(and(...baseConditions, isNotNull(scrobbles.releaseId)))
				.groupBy(releases.id);
			const pool = rows.filter(
				(r) =>
					tagFilteredKeys.has(`album::${normalizeAlbumKey(r.artistName, r.albumName)}`) ||
					tagFilteredKeys.has(`album::${r.releaseId}`)
			);
			if (pool.length === 0) return null;
			chosen = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
		}
		if (!chosen) return null;
		return {
			type,
			artist: chosen.artistName,
			track: null,
			album: chosen.albumName,
			release_id: chosen.releaseId,
			cover_url: chosen.coverUrl ?? null,
			plays: Number(chosen.plays),
			last_listened_at: new Date(Number(chosen.lastPlayed)).toISOString(),
			entity_url: albumHref(chosen.artistName, chosen.albumName)
		};
	}

	let chosen: {
		normalizedTrackKey: string;
		trackName: string;
		artistName: string;
		albumName: string;
		releaseId: string | null;
		plays: number;
		lastPlayed: number;
	} | null;
	if (!tagFilteredKeys) {
		const [cntRow] = await db
			.select({ c: sql<number>`count(distinct ${scrobbles.normalizedTrackKey})` })
			.from(scrobbles)
			.where(and(...baseConditions));
		const total = Number(cntRow?.c ?? 0);
		if (total === 0) return null;
		const pickOffset = Math.min(total - 1, Math.floor(rng() * total));
		chosen =
			(await db
				.select({
					normalizedTrackKey: scrobbles.normalizedTrackKey,
					trackName: scrobbles.trackName,
					artistName: scrobbles.artistName,
					albumName: sql<string>`min(${scrobbles.albumName})`.as('album_name'),
					releaseId: sql<string | null>`max(${scrobbles.releaseId})`.as('release_id'),
					plays: sql<number>`count(*)`.as('plays'),
					lastPlayed: sql<number>`max(${scrobbles.listenedAt})`.as('last_played')
				})
				.from(scrobbles)
				.where(and(...baseConditions))
				.groupBy(scrobbles.normalizedTrackKey)
				.orderBy(asc(scrobbles.normalizedTrackKey))
				.limit(1)
				.offset(pickOffset)
				.then((r) => r[0] ?? null)) ?? null;
	} else {
		const rows = await db
			.select({
				normalizedTrackKey: scrobbles.normalizedTrackKey,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: sql<string>`min(${scrobbles.albumName})`.as('album_name'),
				releaseId: sql<string | null>`max(${scrobbles.releaseId})`.as('release_id'),
				plays: sql<number>`count(*)`.as('plays'),
				lastPlayed: sql<number>`max(${scrobbles.listenedAt})`.as('last_played')
			})
			.from(scrobbles)
			.where(and(...baseConditions))
			.groupBy(scrobbles.normalizedTrackKey);

		const pool = rows.filter(
			(r) =>
				tagFilteredKeys.has(`track::${r.normalizedTrackKey}`) ||
				tagFilteredKeys.has(`artist::${normalizeKeyPart(r.artistName)}`)
		);
		if (pool.length === 0) return null;
		chosen = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
	}
	if (!chosen) return null;
	let coverUrl: string | null = null;
	if (chosen.releaseId) {
		const rel = await db
			.select({ coverUrl: releases.coverUrl })
			.from(releases)
			.where(eq(releases.id, chosen.releaseId))
			.limit(1)
			.then((r) => r[0] ?? null);
		coverUrl = rel?.coverUrl ?? null;
	}
	return {
		type,
		artist: chosen.artistName,
		track: chosen.trackName,
		album: chosen.albumName || null,
		release_id: chosen.releaseId ?? null,
		cover_url: coverUrl,
		plays: Number(chosen.plays),
		last_listened_at: new Date(Number(chosen.lastPlayed)).toISOString(),
		entity_url: trackHref(chosen.artistName, chosen.trackName)
	};
}

/* -------------------------------------------------------------------------- */
/* Obsessions                                                                 */
/* -------------------------------------------------------------------------- */

export const OBSESSION_DURATION_DAYS = 7;

export interface ObsessionDto {
	id: string;
	track: string;
	artist: string;
	album: string;
	normalized_track_key: string;
	recording_mbid: string | null;
	reason: string;
	visibility: 'public' | 'unlisted' | 'followers';
	started_at: string;
	expires_at: string;
	ended_at: string | null;
	active: boolean;
}

function obsessionRowToDto(row: typeof obsessions.$inferSelect, now = new Date()): ObsessionDto {
	const active = row.endedAt === null && row.expiresAt.getTime() > now.getTime();
	return {
		id: row.id,
		track: row.trackName,
		artist: row.artistName,
		album: row.albumName,
		normalized_track_key: row.normalizedTrackKey,
		recording_mbid: row.recordingMbid ?? null,
		reason: row.reason,
		visibility: (row.visibility as ObsessionDto['visibility']) || 'public',
		started_at: row.startedAt.toISOString(),
		expires_at: row.expiresAt.toISOString(),
		ended_at: row.endedAt ? row.endedAt.toISOString() : null,
		active
	};
}

export function getActorObsessions(
	actorId: string,
	options?: { includeHistory?: boolean; includeFollowersOnly?: boolean; limit?: number }
): { active: ObsessionDto | null; history: ObsessionDto[] } {
	const now = new Date();
	const rows = db
		.select()
		.from(obsessions)
		.where(eq(obsessions.actorId, actorId))
		.orderBy(desc(obsessions.startedAt))
		.all();

	const activeCandidate = rows.find(
		(r) => r.endedAt === null && r.expiresAt.getTime() > now.getTime()
	);
	const activeRow =
		activeCandidate && (options?.includeFollowersOnly || activeCandidate.visibility !== 'followers')
			? activeCandidate
			: undefined;
	const historyRows = rows
		.filter((r) => r !== activeCandidate)
		.filter((r) => {
			if (options?.includeFollowersOnly) return true;
			return r.visibility === 'public' || r.visibility === 'unlisted';
		})
		.slice(0, Math.max(0, Math.min(50, options?.limit ?? 20)));

	return {
		active: activeRow ? obsessionRowToDto(activeRow, now) : null,
		history:
			options?.includeHistory === false ? [] : historyRows.map((r) => obsessionRowToDto(r, now))
	};
}

function buildObsessionFeaturedPin(artist: string, track: string, reason: string) {
	return {
		type: 'track' as const,
		title: track,
		subtitle: reason ? `${artist} — ${reason}` : artist
	};
}

function isObsessionFeaturedPin(
	rawJson: string | null | undefined,
	activeObsessions: Array<{ artistName: string; trackName: string; reason: string }>
): boolean {
	if (!rawJson) return true;
	try {
		const parsed = JSON.parse(rawJson) as Record<string, unknown> | null;
		if (!parsed || typeof parsed !== 'object') return true;
		if (parsed.type === 'obsession') return true;
		if (parsed.type !== 'track' || typeof parsed.title !== 'string') return false;
		return activeObsessions.some((obs) => {
			if (parsed.title !== obs.trackName) return false;
			const expectedWithReason = obs.reason ? `${obs.artistName} — ${obs.reason}` : obs.artistName;
			return parsed.subtitle === obs.artistName || parsed.subtitle === expectedWithReason;
		});
	} catch {
		return true;
	}
}

export function setActorObsession(
	actorId: string,
	input: {
		artist?: unknown;
		track?: unknown;
		album?: unknown;
		recording_mbid?: unknown;
		reason?: unknown;
		visibility?: unknown;
	}
): ObsessionDto {
	const artist = typeof input.artist === 'string' ? input.artist.trim().slice(0, 300) : '';
	const track = typeof input.track === 'string' ? input.track.trim().slice(0, 300) : '';
	const album = typeof input.album === 'string' ? input.album.trim().slice(0, 300) : '';
	const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 200) : '';
	const recordingMbid =
		typeof input.recording_mbid === 'string' && input.recording_mbid.trim()
			? input.recording_mbid.trim().slice(0, 64)
			: null;
	const visibility =
		input.visibility === 'unlisted' || input.visibility === 'followers'
			? input.visibility
			: 'public';

	if (!artist || !track) {
		throw new Error('artist and track are required.');
	}

	const normalizedTrackKey = normalizeTrackKey(artist, track);
	const now = new Date();
	const expiresAt = new Date(now.getTime() + OBSESSION_DURATION_DAYS * DAY_MS);

	const inserted = db.transaction(
		(tx) => {
			const prevActive = tx
				.select({
					artistName: obsessions.artistName,
					trackName: obsessions.trackName,
					reason: obsessions.reason
				})
				.from(obsessions)
				.where(and(eq(obsessions.actorId, actorId), sql`${obsessions.endedAt} is null`))
				.all();

			tx.update(obsessions)
				.set({ endedAt: now })
				.where(and(eq(obsessions.actorId, actorId), sql`${obsessions.endedAt} is null`))
				.run();

			const row = tx
				.insert(obsessions)
				.values({
					actorId,
					trackName: track,
					artistName: artist,
					albumName: album,
					normalizedTrackKey,
					recordingMbid,
					reason,
					visibility,
					startedAt: now,
					expiresAt
				})
				.returning()
				.get();

			const actorRow = tx
				.select({ featuredItemJson: actors.featuredItemJson })
				.from(actors)
				.where(eq(actors.id, actorId))
				.limit(1)
				.get();

			if (isObsessionFeaturedPin(actorRow?.featuredItemJson, prevActive)) {
				const nextFeatured =
					visibility === 'public' || visibility === 'unlisted'
						? JSON.stringify(buildObsessionFeaturedPin(artist, track, reason))
						: null;
				if ((actorRow?.featuredItemJson ?? null) !== nextFeatured) {
					tx.update(actors)
						.set({
							featuredItemJson: nextFeatured,
							updatedAt: now
						})
						.where(eq(actors.id, actorId))
						.run();
				}
			}

			return row;
		},
		{ behavior: 'immediate' }
	);

	const localAccount = db
		.select({ username: localAccounts.username })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, actorId))
		.limit(1)
		.get();
	if (localAccount?.username) {
		void broadcastActorUpdate(localAccount.username);
	}

	return obsessionRowToDto(inserted, now);
}

export function clearActorObsession(actorId: string): { ended: number } {
	const now = new Date();
	const result = db.transaction(
		(tx) => {
			const prevActive = tx
				.select({
					artistName: obsessions.artistName,
					trackName: obsessions.trackName,
					reason: obsessions.reason
				})
				.from(obsessions)
				.where(and(eq(obsessions.actorId, actorId), sql`${obsessions.endedAt} is null`))
				.all();

			const res = tx
				.update(obsessions)
				.set({ endedAt: now })
				.where(and(eq(obsessions.actorId, actorId), sql`${obsessions.endedAt} is null`))
				.run();

			const actorRow = tx
				.select({ featuredItemJson: actors.featuredItemJson })
				.from(actors)
				.where(eq(actors.id, actorId))
				.limit(1)
				.get();

			if (
				actorRow?.featuredItemJson &&
				isObsessionFeaturedPin(actorRow.featuredItemJson, prevActive)
			) {
				tx.update(actors)
					.set({ featuredItemJson: null, updatedAt: now })
					.where(eq(actors.id, actorId))
					.run();
			}
			return res.changes;
		},
		{ behavior: 'immediate' }
	);
	const localAccount = db
		.select({ username: localAccounts.username })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, actorId))
		.limit(1)
		.get();
	if (localAccount?.username) {
		void broadcastActorUpdate(localAccount.username);
	}
	return { ended: result };
}

export function getActiveObsessionForViewer(
	actorId: string,
	includeFollowersOnly: boolean
): ObsessionDto | null {
	const now = new Date();
	const row = db
		.select()
		.from(obsessions)
		.where(
			and(
				eq(obsessions.actorId, actorId),
				sql`${obsessions.endedAt} is null`,
				gte(obsessions.expiresAt, now)
			)
		)
		.orderBy(desc(obsessions.startedAt))
		.limit(1)
		.get();
	if (!row) return null;
	if (!includeFollowersOnly && row.visibility === 'followers') return null;
	return obsessionRowToDto(row, now);
}

export interface ObsessionWithCoverDto extends ObsessionDto {
	cover_url: string | null;
}

export async function attachObsessionCovers(
	actorId: string,
	items: ObsessionDto[],
	options?: { includeFollowersOnly?: boolean }
): Promise<ObsessionWithCoverDto[]> {
	if (items.length === 0) return [];
	const allowedVisibilities =
		options?.includeFollowersOnly === false ? [...PUBLIC_VISIBILITIES] : [...ALL_VISIBILITIES];

	const albumKeys = [
		...new Set(
			items
				.filter((item) => item.album.trim().length > 0)
				.map((item) => normalizeAlbumKey(item.artist, item.album))
		)
	];
	const coverByAlbumKey = new Map<string, string>();
	if (albumKeys.length > 0) {
		const matchedReleases = await db
			.select({ normalizedKey: releases.normalizedKey, coverUrl: releases.coverUrl })
			.from(releases)
			.where(and(inArray(releases.normalizedKey, albumKeys), isNotNull(releases.coverUrl)));
		for (const rel of matchedReleases) {
			if (rel.coverUrl) {
				coverByAlbumKey.set(rel.normalizedKey, rel.coverUrl);
			}
		}
	}

	const missingTrackKeys = [
		...new Set(
			items
				.filter((item) => {
					const albumKey = item.album.trim() ? normalizeAlbumKey(item.artist, item.album) : null;
					return !albumKey || !coverByAlbumKey.has(albumKey);
				})
				.map((item) => item.normalized_track_key)
		)
	];
	const coverByTrackKey = new Map<string, string>();
	if (missingTrackKeys.length > 0) {
		const scrobbleCovers = await db
			.select({
				normalizedTrackKey: scrobbles.normalizedTrackKey,
				coverUrl: sql<string>`max(${releases.coverUrl})`.as('cover_url')
			})
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(
				and(
					eq(scrobbles.actorId, actorId),
					inArray(scrobbles.normalizedTrackKey, missingTrackKeys),
					inArray(scrobbles.visibility, allowedVisibilities),
					isNotNull(releases.coverUrl)
				)
			)
			.groupBy(scrobbles.normalizedTrackKey)
			.orderBy(desc(sql`max(${scrobbles.listenedAt})`));
		for (const row of scrobbleCovers) {
			if (row.coverUrl && !coverByTrackKey.has(row.normalizedTrackKey)) {
				coverByTrackKey.set(row.normalizedTrackKey, row.coverUrl);
			}
		}
	}

	return items.map((item) => {
		const albumKey = item.album.trim() ? normalizeAlbumKey(item.artist, item.album) : null;
		const coverUrl =
			(albumKey ? coverByAlbumKey.get(albumKey) : undefined) ??
			coverByTrackKey.get(item.normalized_track_key) ??
			null;
		return {
			...item,
			cover_url: coverUrl
		};
	});
}

/* -------------------------------------------------------------------------- */
/* Neighbors & multi-neighbor recommendations                                 */
/* -------------------------------------------------------------------------- */

export type NeighborsPeriod = '30d' | 'all';

export interface NeighborEntry {
	handle: string;
	username: string | null;
	display_name: string;
	avatar_url: string | null;
	score: number;
	label: string;
	shared_artists: string[];
}

export interface NeighborRef {
	handle: string;
	username: string | null;
	display_name: string;
}

export interface NeighborRecommendation {
	artist: string;
	sample_album: string | null;
	cover_url: string | null;
	neighbor_count: number;
	neighbor_handles: string[];
	neighbor_refs: NeighborRef[];
}

export interface NeighborsResponse {
	period: NeighborsPeriod;
	neighbors: NeighborEntry[];
	recommendations: NeighborRecommendation[];
}

const NEIGHBOR_CACHE_TTL_MS = 10 * 60 * 1000;
const neighborCache = new Map<string, { expiresAt: number; value: NeighborsResponse }>();

export function clearNeighborsCacheForTest(): void {
	neighborCache.clear();
}

export function invalidateNeighborCache(): void {
	neighborCache.clear();
}

function neighborScoreLabel(score: number): string {
	if (score >= 80) return 'Twin listeners';
	if (score >= 60) return 'Strong match';
	if (score >= 40) return 'Kindred';
	if (score >= 20) return 'Some overlap';
	return 'Different lanes';
}

export function parseNeighborsPeriod(raw: string | null | undefined): NeighborsPeriod {
	return raw === 'all' ? 'all' : '30d';
}

export async function getActorNeighbors(
	actorId: string,
	options: { period?: NeighborsPeriod; limit?: number; now?: Date } = {}
): Promise<NeighborsResponse> {
	const period = options.period ?? '30d';
	const limit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 10)));
	const now = options.now ?? new Date();
	const cacheKey = `${actorId}::${period}::${limit}::${Math.floor(now.getTime() / NEIGHBOR_CACHE_TTL_MS)}`;
	const cached = neighborCache.get(cacheKey);
	if (cached && cached.expiresAt > now.getTime()) {
		return cached.value;
	}

	const since = period === 'all' ? null : new Date(now.getTime() - 30 * DAY_MS);

	const targetRows = await db
		.select({
			artistKey: scrobbles.normalizedArtistKey,
			artistName: sql<string>`min(${scrobbles.artistName})`.as('artist_name'),
			plays: sql<number>`count(*)`.as('plays')
		})
		.from(scrobbles)
		.where(
			and(
				eq(scrobbles.actorId, actorId),
				inArray(scrobbles.visibility, [...PUBLIC_VISIBILITIES]),
				...(since ? [gte(scrobbles.listenedAt, since)] : [])
			)
		)
		.groupBy(scrobbles.normalizedArtistKey);

	const targetMap = new Map<string, { name: string; plays: number }>();
	let targetTotal = 0;
	for (const row of targetRows) {
		if (!row.artistKey) continue;
		const plays = Number(row.plays);
		targetMap.set(row.artistKey, { name: row.artistName, plays });
		targetTotal += plays;
	}

	if (targetMap.size === 0 || targetTotal === 0) {
		const empty: NeighborsResponse = { period, neighbors: [], recommendations: [] };
		neighborCache.set(cacheKey, { expiresAt: now.getTime() + NEIGHBOR_CACHE_TTL_MS, value: empty });
		return empty;
	}

	// Candidate pool: top 100 active public actors in the period
	const candidateRows = await db
		.select({
			actorId: scrobbles.actorId,
			plays: sql<number>`count(*)`.as('plays')
		})
		.from(scrobbles)
		.where(
			and(
				inArray(scrobbles.visibility, [...PUBLIC_ONLY_VISIBILITIES]),
				...(since ? [gte(scrobbles.listenedAt, since)] : [])
			)
		)
		.groupBy(scrobbles.actorId)
		.orderBy(desc(sql`count(*)`))
		.limit(100);

	const candidateIds = candidateRows.map((r) => r.actorId).filter((id) => id !== actorId);

	if (candidateIds.length === 0) {
		const empty: NeighborsResponse = { period, neighbors: [], recommendations: [] };
		neighborCache.set(cacheKey, { expiresAt: now.getTime() + NEIGHBOR_CACHE_TTL_MS, value: empty });
		return empty;
	}

	const accountRows = await db
		.select({
			actorId: localAccounts.actorId,
			username: localAccounts.username,
			prefsJson: localAccounts.prefsJson,
			handle: actors.handle,
			displayName: actors.displayName,
			avatarUrl: actors.avatarUrl,
			isLocal: actors.isLocal
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(inArray(localAccounts.actorId, candidateIds));

	const eligible = accountRows.filter((row) => {
		const prefs = parseAccountPrefs(row.prefsJson);
		return !prefs.hideFromNeighbors;
	});

	if (eligible.length === 0) {
		const empty: NeighborsResponse = { period, neighbors: [], recommendations: [] };
		neighborCache.set(cacheKey, { expiresAt: now.getTime() + NEIGHBOR_CACHE_TTL_MS, value: empty });
		return empty;
	}

	const eligibleIds = eligible.map((e) => e.actorId);
	const artistRows = await db
		.select({
			actorId: scrobbles.actorId,
			artistKey: scrobbles.normalizedArtistKey,
			artistName: sql<string>`min(${scrobbles.artistName})`.as('artist_name'),
			plays: sql<number>`count(*)`.as('plays')
		})
		.from(scrobbles)
		.where(
			and(
				inArray(scrobbles.actorId, eligibleIds),
				inArray(scrobbles.visibility, [...PUBLIC_ONLY_VISIBILITIES]),
				...(since ? [gte(scrobbles.listenedAt, since)] : [])
			)
		)
		.groupBy(scrobbles.actorId, scrobbles.normalizedArtistKey);

	const byActor = new Map<string, Map<string, { name: string; plays: number }>>();
	for (const row of artistRows) {
		if (!row.artistKey) continue;
		if (!byActor.has(row.actorId)) byActor.set(row.actorId, new Map());
		byActor.get(row.actorId)!.set(row.artistKey, {
			name: row.artistName,
			plays: Number(row.plays)
		});
	}

	const accountById = new Map(eligible.map((e) => [e.actorId, e]));
	const neighbors: Array<NeighborEntry & { actorId: string }> = [];

	for (const [candId, artistMap] of byActor.entries()) {
		const account = accountById.get(candId);
		if (!account) continue;
		let candTotal = 0;
		let dot = 0;
		const shared: Array<{ name: string; weight: number }> = [];
		for (const [key, val] of artistMap.entries()) {
			candTotal += val.plays;
			const target = targetMap.get(key);
			if (target) {
				dot += target.plays * val.plays;
				shared.push({ name: val.name, weight: Math.min(target.plays, val.plays) });
			}
		}
		if (candTotal === 0 || shared.length === 0) continue;
		const cosine = dot / (Math.sqrt(targetTotal) * Math.sqrt(candTotal));
		const score = Math.round(cosine * 100);
		if (score <= 0) continue;
		shared.sort((a, b) => b.weight - a.weight);
		neighbors.push({
			actorId: candId,
			handle: account.handle,
			username: account.username,
			display_name: account.displayName || account.handle,
			avatar_url: account.avatarUrl,
			score,
			label: neighborScoreLabel(score),
			shared_artists: shared.slice(0, 5).map((s) => s.name)
		});
	}

	neighbors.sort((a, b) => b.score - a.score || a.handle.localeCompare(b.handle));
	const topNeighbors = neighbors.slice(0, limit);

	// Recommendations: artists these neighbors love that the target actor has not scrobbled
	const recCounts = new Map<
		string,
		{ artist: string; count: number; refs: Map<string, NeighborRef>; weight: number }
	>();
	for (const neighbor of topNeighbors) {
		const artistMap = byActor.get(neighbor.actorId);
		if (!artistMap) continue;
		for (const [key, val] of artistMap.entries()) {
			if (targetMap.has(key)) continue;
			const entry = recCounts.get(key) ?? {
				artist: val.name,
				count: 0,
				refs: new Map<string, NeighborRef>(),
				weight: 0
			};
			entry.count += 1;
			if (!entry.refs.has(neighbor.handle)) {
				entry.refs.set(neighbor.handle, {
					handle: neighbor.handle,
					username: neighbor.username,
					display_name: neighbor.display_name
				});
			}
			entry.weight += val.plays;
			recCounts.set(key, entry);
		}
	}

	const recSorted = [...recCounts.values()]
		.sort((a, b) => b.count - a.count || b.weight - a.weight || a.artist.localeCompare(b.artist))
		.slice(0, 8);

	const recommendations: NeighborRecommendation[] = [];
	for (const rec of recSorted) {
		const sample = await db
			.select({
				albumName: releases.albumName,
				coverUrl: releases.coverUrl
			})
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(
				and(
					inArray(scrobbles.actorId, eligibleIds),
					sql`lower(${scrobbles.artistName}) = lower(${rec.artist})`,
					inArray(scrobbles.visibility, [...PUBLIC_ONLY_VISIBILITIES])
				)
			)
			.groupBy(releases.id)
			.orderBy(desc(sql`count(*)`))
			.limit(1)
			.then((r) => r[0] ?? null);
		const neighborRefs = [...rec.refs.values()].slice(0, 5);
		recommendations.push({
			artist: rec.artist,
			sample_album: sample?.albumName ?? null,
			cover_url: sample?.coverUrl ?? null,
			neighbor_count: rec.count,
			neighbor_handles: neighborRefs.map((ref) => ref.handle),
			neighbor_refs: neighborRefs
		});
	}

	const value: NeighborsResponse = {
		period,
		neighbors: topNeighbors.map((n) => ({
			handle: n.handle,
			username: n.username,
			display_name: n.display_name,
			avatar_url: n.avatar_url,
			score: n.score,
			label: n.label,
			shared_artists: n.shared_artists
		})),
		recommendations
	};
	neighborCache.set(cacheKey, { expiresAt: now.getTime() + NEIGHBOR_CACHE_TTL_MS, value });
	return value;
}
