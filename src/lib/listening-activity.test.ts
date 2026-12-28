import { describe, expect, it } from 'vitest';
import {
	buildListeningActivitySummary,
	formatDateRangeChip,
	resolveActivityGranularity,
	selectActivityAxisTicks
} from './listening-activity';

describe('listening-activity bucketing', () => {
	const now = new Date('2026-05-30T15:00:00.000Z');

	it('selects day buckets for 7d and 30d, week for 90d and 180d, month for 1y', () => {
		expect(resolveActivityGranularity('7d', null, now)).toBe('day');
		expect(resolveActivityGranularity('30d', null, now)).toBe('day');
		expect(resolveActivityGranularity('90d', null, now)).toBe('week');
		expect(resolveActivityGranularity('180d', null, now)).toBe('week');
		expect(resolveActivityGranularity('1y', null, now)).toBe('month');
	});

	it('selects month vs year for all-time based on 24-month span threshold', () => {
		expect(resolveActivityGranularity('all', null, now)).toBe('month');
		expect(resolveActivityGranularity('all', new Date('2025-01-15T00:00:00Z'), now)).toBe('month');
		expect(resolveActivityGranularity('all', new Date('2023-01-15T00:00:00Z'), now)).toBe('year');
	});

	it('builds contiguous zero-filled daily buckets with accurate total, average, and max', () => {
		const summary = buildListeningActivitySummary({
			period: '7d',
			countsByBucketKey: new Map([
				['2026-05-24', 4],
				['2026-05-28', 12],
				['2026-05-30', 8]
			]),
			now
		});

		expect(summary.granularity).toBe('day');
		expect(summary.buckets).toHaveLength(8); // May 23 .. May 30 inclusive
		expect(summary.totalSpins).toBe(24);
		expect(summary.averagePerBucket).toBe(3);
		expect(summary.maxBucketCount).toBe(12);
		expect(summary.buckets[0]).toMatchObject({
			key: '2026-05-23',
			fromDate: '2026-05-23',
			toDate: '2026-05-23',
			count: 0
		});
		expect(summary.buckets[summary.buckets.length - 1]).toMatchObject({
			key: '2026-05-30',
			fromDate: '2026-05-30',
			toDate: '2026-05-30',
			count: 8
		});
	});

	it('builds weekly buckets for 90d with Mon–Sun UTC bounds', () => {
		const summary = buildListeningActivitySummary({
			period: '90d',
			countsByBucketKey: new Map([['2026-05-25', 15]]),
			now
		});

		expect(summary.granularity).toBe('week');
		expect(summary.buckets.length).toBeGreaterThanOrEqual(13);
		const lastBucket = summary.buckets[summary.buckets.length - 1];
		expect(lastBucket).toMatchObject({
			key: '2026-05-25',
			fromDate: '2026-05-25',
			toDate: '2026-05-31',
			count: 15
		});
		expect(summary.totalSpins).toBe(15);
		expect(Number.isNaN(summary.averagePerBucket)).toBe(false);
	});

	it('builds monthly buckets for 1y with exact month-end dates including Feb leap/non-leap', () => {
		const summary = buildListeningActivitySummary({
			period: '1y',
			countsByBucketKey: new Map([['2026-02', 42]]),
			now
		});

		expect(summary.granularity).toBe('month');
		const feb = summary.buckets.find((b) => b.key === '2026-02');
		expect(feb).toMatchObject({
			fromDate: '2026-02-01',
			toDate: '2026-02-28',
			count: 42
		});
		expect(summary.totalSpins).toBe(42);
	});

	it('builds yearly buckets for multi-year all-time spans and empty state without NaN', () => {
		const emptyAll = buildListeningActivitySummary({
			period: 'all',
			countsByBucketKey: new Map(),
			earliestListenAt: null,
			now
		});
		expect(emptyAll.buckets).toEqual([]);
		expect(emptyAll.totalSpins).toBe(0);
		expect(emptyAll.averagePerBucket).toBe(0);
		expect(emptyAll.maxBucketCount).toBe(0);

		const multiYear = buildListeningActivitySummary({
			period: 'all',
			countsByBucketKey: new Map([
				['2022', 100],
				['2026', 250]
			]),
			earliestListenAt: new Date('2022-03-10T00:00:00Z'),
			now
		});
		expect(multiYear.granularity).toBe('year');
		expect(multiYear.buckets.map((b) => b.key)).toEqual(['2022', '2023', '2024', '2025', '2026']);
		expect(multiYear.totalSpins).toBe(350);
		expect(multiYear.averagePerBucket).toBe(70);
		expect(multiYear.buckets[0]).toMatchObject({
			fromDate: '2022-01-01',
			toDate: '2022-12-31',
			count: 100
		});
	});

	it('selects evenly spaced axis ticks and formats date range chips', () => {
		const summary = buildListeningActivitySummary({
			period: '30d',
			countsByBucketKey: new Map(),
			now
		});
		const ticks = selectActivityAxisTicks(summary.buckets, 5);
		expect(ticks).toHaveLength(5);
		expect(ticks[0]).toBe(summary.buckets[0].tickLabel);
		expect(ticks[4]).toBe(summary.buckets[summary.buckets.length - 1].tickLabel);

		expect(formatDateRangeChip('2026-05-18', '2026-05-18')).toBe('May 18, 2026');
		expect(formatDateRangeChip('2026-05-11', '2026-05-17')).toBe('May 11, 2026 – May 17, 2026');
		expect(formatDateRangeChip('2026-05-11', '')).toBe('From May 11, 2026');
		expect(formatDateRangeChip('', '2026-05-17')).toBe('Through May 17, 2026');
	});
});
