import { describe, expect, it } from 'vitest';
import {
	DEFAULT_FALLBACK_DURATION_MS,
	MAX_ALBUM_FUTURE_SKEW_MS,
	computeStaggeredTimestamps,
	formatAlbumBatchSummary,
	formatEditionLabel,
	formatTotalDuration,
	formatTrackDuration,
	parseAlbumInput
} from './album-batch';

const REL_MBID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const RG_MBID = '11111111-2222-3333-4444-555555555555';

describe('parseAlbumInput', () => {
	it('parses release and release-group URLs, UUIDs, unsupported URLs, and queries', () => {
		expect(parseAlbumInput('   ')).toEqual({ kind: 'empty' });
		expect(parseAlbumInput(`https://musicbrainz.org/release/${REL_MBID}`)).toEqual({
			kind: 'url',
			entityType: 'release',
			mbid: REL_MBID,
			url: `https://musicbrainz.org/release/${REL_MBID}`
		});
		expect(parseAlbumInput(`https://www.musicbrainz.org/release-group/${RG_MBID}?foo=1`)).toEqual({
			kind: 'url',
			entityType: 'release-group',
			mbid: RG_MBID,
			url: `https://www.musicbrainz.org/release-group/${RG_MBID}?foo=1`
		});
		expect(parseAlbumInput(`https://musicbrainz.org/recording/${REL_MBID}`)).toEqual({
			kind: 'unsupported_url',
			entityType: 'recording'
		});
		expect(parseAlbumInput(`https://musicbrainz.org/artist/${REL_MBID}`)).toEqual({
			kind: 'unsupported_url',
			entityType: 'artist'
		});
		expect(parseAlbumInput(REL_MBID.toUpperCase())).toEqual({
			kind: 'uuid',
			mbid: REL_MBID
		});
		expect(parseAlbumInput('Music Has the Right to Children')).toEqual({
			kind: 'search',
			query: 'Music Has the Right to Children'
		});
	});
});

describe('computeStaggeredTimestamps', () => {
	const nowMs = 1_767_100_000_000;
	const tracks = [
		{ id: 't1', durationMs: 77_000 }, // 1:17
		{ id: 't2', durationMs: null }, // fallback 3:00 (180_000)
		{ id: 't3', durationMs: 151_000 } // 2:31
	];
	const totalMs = 77_000 + DEFAULT_FALLBACK_DURATION_MS + 151_000;

	it('staggers backwards from now in finished_now mode with 180s fallback for null duration', () => {
		const res = computeStaggeredTimestamps(tracks, {
			anchorMode: 'finished_now',
			anchorMs: nowMs,
			nowMs
		});
		expect(res.exceedsFutureLimit).toBe(false);
		expect(res.error).toBeNull();
		expect(res.totalDurationMs).toBe(totalMs);
		expect(res.timestampsById.t1).toBe(nowMs - totalMs);
		expect(res.timestampsById.t2).toBe(nowMs - totalMs + 77_000);
		expect(res.timestampsById.t3).toBe(nowMs - 151_000);
	});

	it('staggers forward in started_at mode and blocks when final track exceeds 5-minute future limit', () => {
		const pastStart = nowMs - 3_600_000;
		const validRes = computeStaggeredTimestamps(tracks, {
			anchorMode: 'started_at',
			anchorMs: pastStart,
			nowMs
		});
		expect(validRes.exceedsFutureLimit).toBe(false);
		expect(validRes.error).toBeNull();
		expect(validRes.timestampsById.t1).toBe(pastStart);
		expect(validRes.timestampsById.t2).toBe(pastStart + 77_000);
		expect(validRes.timestampsById.t3).toBe(pastStart + 77_000 + DEFAULT_FALLBACK_DURATION_MS);

		// Start time 3 minutes after now -> track 3 starts at now + 3m + 4m17s (> 5m future limit)
		const tooLateStart = nowMs + 3 * 60 * 1000;
		const futureRes = computeStaggeredTimestamps(tracks, {
			anchorMode: 'started_at',
			anchorMs: tooLateStart,
			nowMs
		});
		expect(futureRes.exceedsFutureLimit).toBe(true);
		expect(futureRes.error).toContain('more than 5 minutes in the future');
	});

	it('blocks finished_at when finish time exceeds 5-minute future skew', () => {
		const tooFutureFinish = nowMs + MAX_ALBUM_FUTURE_SKEW_MS + 60_000;
		const res = computeStaggeredTimestamps(tracks, {
			anchorMode: 'finished_at',
			anchorMs: tooFutureFinish,
			nowMs
		});
		expect(res.exceedsFutureLimit).toBe(true);
		expect(res.error).toContain('5 minutes in the future');
	});
});

describe('formatting helpers', () => {
	it('formats track durations, totals, edition labels, and batch summaries', () => {
		expect(formatTrackDuration(77_000)).toBe('1:17');
		expect(formatTrackDuration(3_725_000)).toBe('1:02:05');
		expect(formatTrackDuration(null)).toBe('—');
		expect(formatTotalDuration(2_058_000)).toBe('34:18');

		expect(
			formatEditionLabel({
				mbid: REL_MBID,
				title: 'Music Has the Right to Children',
				date: '1998-04-20',
				country: 'GB',
				format: 'CD',
				track_count: 17,
				cover_url: null
			})
		).toBe('1998 · GB · CD · 17 tracks');

		expect(formatAlbumBatchSummary(8, 2, 'Homogenic')).toBe(
			'Logged 8 tracks (2 duplicates skipped).'
		);
		expect(formatAlbumBatchSummary(10, 0, 'Homogenic')).toBe('Logged 10 tracks from Homogenic.');
		expect(formatAlbumBatchSummary(0, 3)).toBe(
			'Skipped 3 duplicate tracks (already logged recently).'
		);
	});
});
