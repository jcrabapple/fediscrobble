import { getStatsPeriodSince, type StatsPeriod } from './stats-period';

export type ActivityGranularity = 'day' | 'week' | 'month' | 'year';

export type ProfileChartCategory = 'artists' | 'albums' | 'tracks';

export interface ProfileChartTotals {
	artists: number;
	albums: number;
	tracks: number;
}

export interface ProfileChartArtistItem {
	rank: number;
	artistName: string;
	playCount: number;
}

export interface ProfileChartAlbumItem {
	rank: number;
	releaseId: string;
	artistName: string;
	albumName: string;
	coverUrl: string | null;
	playCount: number;
}

export interface ProfileChartTrackItem {
	rank: number;
	normalizedTrackKey: string;
	trackName: string;
	artistName: string;
	playCount: number;
}

export type ProfileChartPageResult =
	| {
			category: 'artists';
			period: StatsPeriod;
			page: number;
			pageSize: number;
			totalCount: number;
			cappedTotalCount: number;
			totalPages: number;
			maxPlayCount: number;
			items: ProfileChartArtistItem[];
	  }
	| {
			category: 'albums';
			period: StatsPeriod;
			page: number;
			pageSize: number;
			totalCount: number;
			cappedTotalCount: number;
			totalPages: number;
			maxPlayCount: number;
			items: ProfileChartAlbumItem[];
	  }
	| {
			category: 'tracks';
			period: StatsPeriod;
			page: number;
			pageSize: number;
			totalCount: number;
			cappedTotalCount: number;
			totalPages: number;
			maxPlayCount: number;
			items: ProfileChartTrackItem[];
	  };

export interface ActivityBucket {
	key: string;
	label: string;
	tickLabel: string;
	fromDate: string;
	toDate: string;
	count: number;
}

export interface ListeningActivitySummary {
	granularity: ActivityGranularity;
	unitLabel: ActivityGranularity;
	totalSpins: number;
	averagePerBucket: number;
	maxBucketCount: number;
	buckets: ActivityBucket[];
}

const SHORT_MONTHS = [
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
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(n: number): string {
	return String(n).padStart(2, '0');
}

export function formatUtcIsoDate(date: Date): string {
	return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function parseUtcIsoDate(iso: string): Date {
	const [y, m, d] = iso.split('-').map((part) => Number.parseInt(part, 10));
	return new Date(Date.UTC(y, m - 1, d));
}

/**
 * Returns the UTC Monday (start of ISO week) for a given UTC date.
 */
export function getUtcWeekStart(date: Date): Date {
	const dayOfWeek = date.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
	const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
	return new Date(
		Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + diffToMonday)
	);
}

function getLastDayOfUtcMonth(year: number, monthIndex: number): number {
	return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function formatDayLabel(date: Date, includeYear: boolean): string {
	const month = SHORT_MONTHS[date.getUTCMonth()];
	const day = date.getUTCDate();
	return includeYear ? `${month} ${day}, ${date.getUTCFullYear()}` : `${month} ${day}`;
}

function formatWeekLabel(start: Date, end: Date): string {
	const startMonth = SHORT_MONTHS[start.getUTCMonth()];
	const endMonth = SHORT_MONTHS[end.getUTCMonth()];
	if (start.getUTCFullYear() !== end.getUTCFullYear()) {
		return `${startMonth} ${start.getUTCDate()}, ${start.getUTCFullYear()} – ${endMonth} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
	}
	if (start.getUTCMonth() === end.getUTCMonth()) {
		return `${startMonth} ${start.getUTCDate()} – ${end.getUTCDate()}`;
	}
	return `${startMonth} ${start.getUTCDate()} – ${endMonth} ${end.getUTCDate()}`;
}

export function resolveActivityGranularity(
	period: StatsPeriod,
	earliestListenAt: Date | null,
	now: Date = new Date()
): ActivityGranularity {
	switch (period) {
		case '7d':
		case '30d':
			return 'day';
		case '90d':
		case '180d':
			return 'week';
		case '1y':
			return 'month';
		case 'all': {
			if (!earliestListenAt) {
				return 'month';
			}
			const start = earliestListenAt.getTime() <= now.getTime() ? earliestListenAt : now;
			const monthSpan =
				(now.getUTCFullYear() - start.getUTCFullYear()) * 12 +
				(now.getUTCMonth() - start.getUTCMonth()) +
				1;
			return monthSpan > 24 ? 'year' : 'month';
		}
	}
}

/**
 * Builds a contiguous, zero-filled series of UTC time buckets from raw SQL grouped counts.
 * Guarantees finite numbers (no NaN) and accurate totals even for empty periods.
 */
export function buildListeningActivitySummary(args: {
	period: StatsPeriod;
	countsByBucketKey: ReadonlyMap<string, number>;
	earliestListenAt?: Date | null;
	now?: Date;
}): ListeningActivitySummary {
	const now = args.now ?? new Date();
	const earliestListenAt = args.earliestListenAt ?? null;
	const granularity = resolveActivityGranularity(args.period, earliestListenAt, now);

	if (args.period === 'all' && !earliestListenAt && args.countsByBucketKey.size === 0) {
		return {
			granularity,
			unitLabel: granularity,
			totalSpins: 0,
			averagePerBucket: 0,
			maxBucketCount: 0,
			buckets: []
		};
	}

	const since = getStatsPeriodSince(args.period, now);
	const rawStart =
		args.period === 'all'
			? (earliestListenAt ?? now)
			: (since ?? new Date(now.getTime() - 6 * DAY_MS));
	const start = rawStart.getTime() <= now.getTime() ? rawStart : now;

	const buckets: ActivityBucket[] = [];

	if (granularity === 'day') {
		const endUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
		const startUtc = new Date(
			Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())
		);
		const spansYears = startUtc.getUTCFullYear() !== endUtc.getUTCFullYear();

		for (let ms = startUtc.getTime(); ms <= endUtc.getTime(); ms += DAY_MS) {
			const d = new Date(ms);
			const key = formatUtcIsoDate(d);
			buckets.push({
				key,
				label: formatDayLabel(d, spansYears),
				tickLabel: formatDayLabel(d, false),
				fromDate: key,
				toDate: key,
				count: args.countsByBucketKey.get(key) ?? 0
			});
		}
	} else if (granularity === 'week') {
		const startMonday = getUtcWeekStart(start);
		const endMonday = getUtcWeekStart(now);

		for (let ms = startMonday.getTime(); ms <= endMonday.getTime(); ms += 7 * DAY_MS) {
			const weekStart = new Date(ms);
			const weekEnd = new Date(ms + 6 * DAY_MS);
			const key = formatUtcIsoDate(weekStart);
			buckets.push({
				key,
				label: formatWeekLabel(weekStart, weekEnd),
				tickLabel: formatDayLabel(weekStart, false),
				fromDate: key,
				toDate: formatUtcIsoDate(weekEnd),
				count: args.countsByBucketKey.get(key) ?? 0
			});
		}
	} else if (granularity === 'month') {
		const startYear = start.getUTCFullYear();
		const startMonth = start.getUTCMonth();
		const endYear = now.getUTCFullYear();
		const endMonth = now.getUTCMonth();

		let y = startYear;
		let m = startMonth;
		while (y < endYear || (y === endYear && m <= endMonth)) {
			const key = `${y}-${pad2(m + 1)}`;
			const lastDay = getLastDayOfUtcMonth(y, m);
			const shortMonth = SHORT_MONTHS[m];
			buckets.push({
				key,
				label: `${shortMonth} ${y}`,
				tickLabel: m === 0 || buckets.length === 0 ? `${shortMonth} ${y}` : shortMonth,
				fromDate: `${key}-01`,
				toDate: `${key}-${pad2(lastDay)}`,
				count: args.countsByBucketKey.get(key) ?? 0
			});
			m += 1;
			if (m > 11) {
				m = 0;
				y += 1;
			}
		}
	} else {
		const startYear = start.getUTCFullYear();
		const endYear = now.getUTCFullYear();

		for (let y = startYear; y <= endYear; y += 1) {
			const key = String(y);
			buckets.push({
				key,
				label: key,
				tickLabel: key,
				fromDate: `${y}-01-01`,
				toDate: `${y}-12-31`,
				count: args.countsByBucketKey.get(key) ?? 0
			});
		}
	}

	let totalSpins = 0;
	let maxBucketCount = 0;
	for (const bucket of buckets) {
		totalSpins += bucket.count;
		if (bucket.count > maxBucketCount) {
			maxBucketCount = bucket.count;
		}
	}

	const averagePerBucket =
		buckets.length > 0 ? Math.round((totalSpins / buckets.length) * 10) / 10 : 0;

	return {
		granularity,
		unitLabel: granularity,
		totalSpins,
		averagePerBucket,
		maxBucketCount,
		buckets
	};
}

/**
 * Selects up to `maxTicks` evenly spaced tick labels (always including first and last when >= 2)
 * for the horizontal axis below the bar chart.
 */
export function selectActivityAxisTicks(
	buckets: readonly ActivityBucket[],
	maxTicks = 5
): string[] {
	if (buckets.length === 0) return [];
	if (buckets.length <= maxTicks) {
		return buckets.map((b) => b.tickLabel);
	}
	const ticks: string[] = [];
	const lastIdx = buckets.length - 1;
	for (let i = 0; i < maxTicks; i += 1) {
		const idx = Math.round((i * lastIdx) / (maxTicks - 1));
		ticks.push(buckets[idx].tickLabel);
	}
	return ticks;
}

/**
 * Formats an active date range (`from` and/or `to` YYYY-MM-DD) for display in the active-filter banner.
 */
export function formatDateRangeChip(fromDate: string, toDate: string): string {
	const formatSingle = (iso: string): string => {
		const parsed = parseUtcIsoDate(iso);
		if (Number.isNaN(parsed.getTime())) return iso;
		return formatDayLabel(parsed, true);
	};

	if (fromDate && toDate) {
		if (fromDate === toDate) {
			return formatSingle(fromDate);
		}
		return `${formatSingle(fromDate)} – ${formatSingle(toDate)}`;
	}
	if (fromDate) {
		return `From ${formatSingle(fromDate)}`;
	}
	if (toDate) {
		return `Through ${formatSingle(toDate)}`;
	}
	return '';
}
