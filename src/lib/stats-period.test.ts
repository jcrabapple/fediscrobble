import { describe, expect, it } from 'vitest';
import {
	STATS_PERIODS,
	getStatsPeriodAltLabel,
	getStatsPeriodCaptionLabel,
	getStatsPeriodLabel,
	getStatsPeriodSince,
	getStatsPeriodTitleLabel,
	parseStatsPeriod,
	type StatsPeriod
} from './stats-period';

describe('stats-period helpers', () => {
	it('parses all six valid periods and falls back to 7d on unknown or empty values', () => {
		const valid: StatsPeriod[] = ['7d', '30d', '90d', '180d', '1y', 'all'];
		for (const period of valid) {
			expect(parseStatsPeriod(period)).toBe(period);
		}
		expect(parseStatsPeriod(null)).toBe('7d');
		expect(parseStatsPeriod(undefined)).toBe('7d');
		expect(parseStatsPeriod('')).toBe('7d');
		expect(parseStatsPeriod('365d')).toBe('7d');
		expect(parseStatsPeriod('quarter')).toBe('7d');
		expect(parseStatsPeriod('1Y')).toBe('7d');
	});

	it('computes rolling since dates for 7, 30, 90, 180, and 365 days and null for all', () => {
		const now = new Date('2026-12-25T12:00:00Z');
		const dayMs = 24 * 60 * 60 * 1000;

		expect(getStatsPeriodSince('7d', now)?.getTime()).toBe(now.getTime() - 7 * dayMs);
		expect(getStatsPeriodSince('30d', now)?.getTime()).toBe(now.getTime() - 30 * dayMs);
		expect(getStatsPeriodSince('90d', now)?.getTime()).toBe(now.getTime() - 90 * dayMs);
		expect(getStatsPeriodSince('180d', now)?.getTime()).toBe(now.getTime() - 180 * dayMs);
		expect(getStatsPeriodSince('1y', now)?.getTime()).toBe(now.getTime() - 365 * dayMs);
		expect(getStatsPeriodSince('all', now)).toBeNull();
	});

	it('returns accurate display, title, alt, and caption labels for all six periods', () => {
		expect(STATS_PERIODS.map((p) => p.value)).toEqual(['7d', '30d', '90d', '180d', '1y', 'all']);

		expect(getStatsPeriodLabel('7d')).toBe('7 days');
		expect(getStatsPeriodLabel('30d')).toBe('30 days');
		expect(getStatsPeriodLabel('90d')).toBe('90 days');
		expect(getStatsPeriodLabel('180d')).toBe('180 days');
		expect(getStatsPeriodLabel('1y')).toBe('1 year');
		expect(getStatsPeriodLabel('all')).toBe('All time');

		expect(getStatsPeriodTitleLabel('7d')).toBe('Past 7 Days');
		expect(getStatsPeriodTitleLabel('30d')).toBe('Past 30 Days');
		expect(getStatsPeriodTitleLabel('90d')).toBe('Past 90 Days');
		expect(getStatsPeriodTitleLabel('180d')).toBe('Past 180 Days');
		expect(getStatsPeriodTitleLabel('1y')).toBe('Past Year');
		expect(getStatsPeriodTitleLabel('all')).toBe('All Time');

		expect(getStatsPeriodAltLabel('7d')).toBe('past 7 days');
		expect(getStatsPeriodAltLabel('30d')).toBe('past 30 days');
		expect(getStatsPeriodAltLabel('90d')).toBe('past 90 days');
		expect(getStatsPeriodAltLabel('180d')).toBe('past 180 days');
		expect(getStatsPeriodAltLabel('1y')).toBe('past year');
		expect(getStatsPeriodAltLabel('all')).toBe('all time');

		expect(getStatsPeriodCaptionLabel('7d')).toBe('this week');
		expect(getStatsPeriodCaptionLabel('30d')).toBe('this month');
		expect(getStatsPeriodCaptionLabel('90d')).toBe('past 90 days');
		expect(getStatsPeriodCaptionLabel('180d')).toBe('past 180 days');
		expect(getStatsPeriodCaptionLabel('1y')).toBe('past year');
		expect(getStatsPeriodCaptionLabel('all')).toBe('all time');
	});
});
