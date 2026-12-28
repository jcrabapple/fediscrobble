export const STATS_PERIODS = [
	{ value: '7d', label: '7 days' },
	{ value: '30d', label: '30 days' },
	{ value: '90d', label: '90 days' },
	{ value: '180d', label: '180 days' },
	{ value: '1y', label: '1 year' },
	{ value: 'all', label: 'All time' }
] as const;

export type StatsPeriod = (typeof STATS_PERIODS)[number]['value'];

const VALID_STATS_PERIODS = new Set<string>(STATS_PERIODS.map((p) => p.value));

const DAY_MS = 24 * 60 * 60 * 1000;

const PERIOD_DAYS: Record<Exclude<StatsPeriod, 'all'>, number> = {
	'7d': 7,
	'30d': 30,
	'90d': 90,
	'180d': 180,
	'1y': 365
};

const PERIOD_LABELS: Record<StatsPeriod, string> = {
	'7d': '7 days',
	'30d': '30 days',
	'90d': '90 days',
	'180d': '180 days',
	'1y': '1 year',
	all: 'All time'
};

const PERIOD_TITLE_LABELS: Record<StatsPeriod, string> = {
	'7d': 'Past 7 Days',
	'30d': 'Past 30 Days',
	'90d': 'Past 90 Days',
	'180d': 'Past 180 Days',
	'1y': 'Past Year',
	all: 'All Time'
};

const PERIOD_ALT_LABELS: Record<StatsPeriod, string> = {
	'7d': 'past 7 days',
	'30d': 'past 30 days',
	'90d': 'past 90 days',
	'180d': 'past 180 days',
	'1y': 'past year',
	all: 'all time'
};

const PERIOD_CAPTION_LABELS: Record<StatsPeriod, string> = {
	'7d': 'this week',
	'30d': 'this month',
	'90d': 'past 90 days',
	'180d': 'past 180 days',
	'1y': 'past year',
	all: 'all time'
};

export function parseStatsPeriod(raw: string | null | undefined): StatsPeriod {
	if (raw && VALID_STATS_PERIODS.has(raw)) {
		return raw as StatsPeriod;
	}
	return '7d';
}

export function getStatsPeriodSince(period: StatsPeriod, now: Date = new Date()): Date | null {
	if (period === 'all') {
		return null;
	}
	return new Date(now.getTime() - PERIOD_DAYS[period] * DAY_MS);
}

export function getStatsPeriodLabel(period: StatsPeriod): string {
	return PERIOD_LABELS[period];
}

export function getStatsPeriodTitleLabel(period: StatsPeriod): string {
	return PERIOD_TITLE_LABELS[period];
}

export function getStatsPeriodAltLabel(period: StatsPeriod): string {
	return PERIOD_ALT_LABELS[period];
}

export function getStatsPeriodCaptionLabel(period: StatsPeriod): string {
	return PERIOD_CAPTION_LABELS[period];
}

export type LeaderboardPeriod = 'today' | 'week' | 'month' | 'all_time';

export const LEADERBOARD_PERIODS = [
	{ value: 'today', label: 'Today' },
	{ value: 'week', label: '7 days' },
	{ value: 'month', label: '30 days' },
	{ value: 'all_time', label: 'All time' }
] as const;

export function parseLeaderboardPeriod(raw: string | null | undefined): LeaderboardPeriod {
	if (raw === 'today' || raw === 'week' || raw === 'month' || raw === 'all_time') {
		return raw;
	}
	return 'week';
}
