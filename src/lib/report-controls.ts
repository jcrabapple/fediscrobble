export type ReportPeriod = 'week' | 'month' | 'year';

export interface ReportNavigation {
	period: ReportPeriod;
	currentRef: string;
	prevRef: string;
	nextRef: string | null;
	isCurrentPeriod: boolean;
}

export interface ReportActiveTarget {
	period: ReportPeriod;
	ref: string;
}

export function formatTzOffsetLabel(tzOffsetMinutes: number): string {
	if (!Number.isFinite(tzOffsetMinutes)) {
		return 'UTC';
	}
	const rounded = Math.trunc(tzOffsetMinutes);
	if (rounded === 0) {
		return 'UTC';
	}
	const sign = rounded > 0 ? '+' : '-';
	const abs = Math.abs(rounded);
	const hours = String(Math.floor(abs / 60)).padStart(2, '0');
	const minutes = String(abs % 60).padStart(2, '0');
	return `UTC${sign}${hours}:${minutes}`;
}

export interface BuildReportHrefOptions {
	profileHref: string;
	period?: ReportPeriod;
	ref?: string | null;
	tzOffsetMinutes?: number;
	includeExplicitZeroTz?: boolean;
	yearInReview?: boolean;
}

export function buildReportHref(options: BuildReportHrefOptions): string {
	const params = new URLSearchParams();
	const tz =
		typeof options.tzOffsetMinutes === 'number' && Number.isFinite(options.tzOffsetMinutes)
			? Math.trunc(options.tzOffsetMinutes)
			: 0;

	if (options.yearInReview && options.ref) {
		if (tz !== 0 || options.includeExplicitZeroTz) {
			params.set('tz_offset', String(tz));
		}
		const query = params.toString();
		const base = `${options.profileHref}/reports/${encodeURIComponent(options.ref)}`;
		return query ? `${base}?${query}` : base;
	}

	if (options.period) {
		params.set('period', options.period);
	}
	if (options.ref) {
		params.set('ref', options.ref);
	}
	if (tz !== 0 || options.includeExplicitZeroTz) {
		params.set('tz_offset', String(tz));
	}

	const query = params.toString();
	const base = `${options.profileHref}/reports`;
	return query ? `${base}?${query}` : base;
}
