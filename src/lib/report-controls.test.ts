import { describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import { buildReportHref, formatTzOffsetLabel } from './report-controls';
import { getReportWindowNavigation, type ActorReportResponse } from './server/reports';
import ScrobbleClock from './components/ScrobbleClock.svelte';
import ReportsPage from '../routes/users/[identifier]/reports/+page.svelte';

vi.mock('$app/state', () => ({
	page: { url: new URL('https://fediscrobble.app/users/alice/reports'), params: {}, state: {} }
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	invalidateAll: vi.fn(),
	replaceState: vi.fn(),
	beforeNavigate: vi.fn()
}));

function makeReport(overrides: Partial<ActorReportResponse> = {}): ActorReportResponse {
	const hourOfDay = new Array<number>(24).fill(0);
	hourOfDay[21] = 19;
	hourOfDay[12] = 9;
	const dayOfWeek = [2, 4, 3, 5, 4, 10, 6];
	return {
		period: 'week',
		ref: '2026-W52',
		from_iso: '2026-12-21T00:00:00.000Z',
		to_iso: '2026-12-28T00:00:00.000Z',
		tz_offset_minutes: 0,
		total_scrobbles: 34,
		prev_total_scrobbles: 20,
		total_duration_ms: 6_000_000,
		active_days: 6,
		longest_streak_days: 5,
		peak_hour_utc: 5,
		peak_day_of_week: 5,
		peak_hour_local: 5,
		peak_day_of_week_local: 5,
		hour_of_day: hourOfDay,
		day_of_week: dayOfWeek,
		discovery: {
			new_artists: 2,
			total_artists: 8,
			new_albums: 1,
			total_albums: 4,
			new_tracks: 5,
			total_tracks: 15,
			artist_discovery_pct: 25
		},
		top_artists: [{ artist: 'Boards of Canada', plays: 12, url: '/artist/Boards%20of%20Canada' }],
		top_albums: [
			{
				release_id: 'rel-1',
				artist: 'Boards of Canada',
				album: 'Geogaddi',
				cover_url: null,
				plays: 10,
				url: '/album/rel-1'
			}
		],
		top_tracks: [
			{
				artist: 'Boards of Canada',
				track: 'Music Is Math',
				album: 'Geogaddi',
				plays: 6,
				url: '/track/Boards%20of%20Canada/Music%20Is%20Math'
			}
		],
		top_tags: [],
		timeline: [],
		...overrides
	};
}

describe('formatTzOffsetLabel and buildReportHref', () => {
	it('formats UTC and East-positive/West-negative offsets cleanly', () => {
		expect(formatTzOffsetLabel(0)).toBe('UTC');
		expect(formatTzOffsetLabel(0.5)).toBe('UTC');
		expect(formatTzOffsetLabel(-0.5)).toBe('UTC');
		expect(formatTzOffsetLabel(-480)).toBe('UTC-08:00');
		expect(formatTzOffsetLabel(60)).toBe('UTC+01:00');
		expect(formatTzOffsetLabel(330)).toBe('UTC+05:30');
		expect(formatTzOffsetLabel(-210)).toBe('UTC-03:30');
	});

	it('builds shareable report URLs while preserving tz_offset', () => {
		expect(
			buildReportHref({
				profileHref: '/users/alice',
				period: 'week',
				ref: '2026-W51',
				tzOffsetMinutes: -480
			})
		).toBe('/users/alice/reports?period=week&ref=2026-W51&tz_offset=-480');

		expect(
			buildReportHref({
				profileHref: '/users/alice',
				period: 'month',
				tzOffsetMinutes: 0,
				includeExplicitZeroTz: true
			})
		).toBe('/users/alice/reports?period=month&tz_offset=0');

		expect(
			buildReportHref({
				profileHref: '/users/alice',
				ref: '2025',
				yearInReview: true,
				tzOffsetMinutes: -480
			})
		).toBe('/users/alice/reports/2025?tz_offset=-480');
	});
});

describe('getReportWindowNavigation', () => {
	const fixedNow = new Date('2026-12-23T12:00:00.000Z'); // 2026-W52, 2026-12, 2026

	it('steps ISO weeks across year boundaries and disables next on current week', () => {
		const boundary = getReportWindowNavigation('week', '2026-W01', fixedNow);
		expect(boundary).toEqual({
			period: 'week',
			currentRef: '2026-W52',
			prevRef: '2025-W52',
			nextRef: '2026-W02',
			isCurrentPeriod: false
		});

		const week53 = getReportWindowNavigation('week', '2020-W53', fixedNow);
		expect(week53.prevRef).toBe('2020-W52');
		expect(week53.nextRef).toBe('2021-W01');

		const current = getReportWindowNavigation('week', '2026-W52', fixedNow);
		expect(current.isCurrentPeriod).toBe(true);
		expect(current.prevRef).toBe('2026-W51');
		expect(current.nextRef).toBeNull();
	});

	it('steps months and years cleanly and disables next on current or future windows', () => {
		const jan = getReportWindowNavigation('month', '2026-01', fixedNow);
		expect(jan.prevRef).toBe('2025-12');
		expect(jan.nextRef).toBe('2026-02');
		expect(jan.isCurrentPeriod).toBe(false);

		const dec = getReportWindowNavigation('month', '2026-12', fixedNow);
		expect(dec.prevRef).toBe('2026-11');
		expect(dec.nextRef).toBeNull();
		expect(dec.isCurrentPeriod).toBe(true);

		const pastYear = getReportWindowNavigation('year', '2025', fixedNow);
		expect(pastYear.prevRef).toBe('2024');
		expect(pastYear.nextRef).toBe('2026');
		expect(pastYear.isCurrentPeriod).toBe(false);

		const futureYear = getReportWindowNavigation('year', '2027', fixedNow);
		expect(futureYear.isCurrentPeriod).toBe(false);
		expect(futureYear.nextRef).toBeNull();

		// Non-canonical 2025-W53 resolves to 2026-W01 start date
		const dec30 = new Date('2025-12-30T12:00:00.000Z');
		const nonCanonicalW53 = getReportWindowNavigation('week', '2025-W53', dec30);
		expect(nonCanonicalW53.currentRef).toBe('2026-W01');
		expect(nonCanonicalW53.nextRef).toBeNull();
		expect(nonCanonicalW53.isCurrentPeriod).toBe(true);

		// Years before 1970 fall back to the current window instead of wrapping Date.UTC
		for (const badYear of ['0000', '0100', '1969']) {
			const fallback = getReportWindowNavigation('year', badYear, fixedNow);
			expect(fallback.currentRef).toBe('2026');
			expect(fallback.prevRef).toBe('2025');
			expect(fallback.isCurrentPeriod).toBe(true);
		}
	});
});

describe('ScrobbleClock and ReportsPage rendering', () => {
	it('renders ScrobbleClock with 24 fixed-height bottom-aligned tracks and responsive grid', () => {
		const hours = Array.from({ length: 24 }, (_, i) => (i === 21 ? 19 : i % 4));
		const days = [1, 2, 3, 4, 5, 10, 6];
		const { body } = render(ScrobbleClock, {
			props: { hourOfDay: hours, dayOfWeek: days, tzOffsetMinutes: -480 }
		});

		expect(body).toContain('times shown in UTC-08:00');
		expect(body).toContain('grid-cols-12');
		expect(body).toContain('md:grid-cols-[repeat(24,minmax(0,1fr))]');
		expect(body.match(/h-\[72px\]/g)).toHaveLength(24);
		expect(body).toContain('>00<');
		expect(body).toContain('>23<');
	});

	it('renders current period controls with disabled Next and UTC labels when tz_offset is 0', () => {
		const report = makeReport({ tz_offset_minutes: 0, peak_hour_local: 5, peak_hour_utc: 5 });
		const { body } = render(ReportsPage, {
			props: {
				data: {
					profile: {
						username: 'alice',
						handle: '@alice@example.org',
						displayName: 'Alice',
						avatarUrl: null
					},
					isOwner: false,
					includeFollowersOnly: false,
					report,
					years: [2026, 2025],
					navigation: {
						period: 'week',
						currentRef: '2026-W52',
						prevRef: '2026-W51',
						nextRef: null,
						isCurrentPeriod: true
					},
					latestActive: { period: 'month', ref: '2026-12' },
					hasExplicitTzOffset: false,
					isYearInReviewRoute: false,
					publicOrigin: 'https://fediscrobble.app',
					viewer: null
				}
			}
		});

		expect(body).toContain('05:00 UTC');
		expect(body).not.toContain('05:00 local');
		expect(body).toContain('Times in UTC');
		expect(body).toContain('/users/alice/reports?period=week&amp;ref=2026-W51');
		expect(body).toContain('disabled');
		expect(body).not.toContain('>Current<');
	});

	it('renders historical period controls with Current, Next, local timezone toggle, and year-in-review stepping', () => {
		const report = makeReport({
			period: 'year',
			ref: '2025',
			tz_offset_minutes: -480,
			peak_hour_local: 21,
			peak_hour_utc: 5
		});
		const { body } = render(ReportsPage, {
			props: {
				data: {
					profile: {
						username: 'alice',
						handle: '@alice@example.org',
						displayName: 'Alice',
						avatarUrl: null
					},
					isOwner: false,
					includeFollowersOnly: false,
					report,
					years: [2026, 2025],
					navigation: {
						period: 'year',
						currentRef: '2026',
						prevRef: '2024',
						nextRef: '2026',
						isCurrentPeriod: false
					},
					latestActive: { period: 'year', ref: '2026' },
					hasExplicitTzOffset: true,
					isYearInReviewRoute: true,
					publicOrigin: 'https://fediscrobble.app',
					viewer: null
				}
			}
		});

		expect(body).toContain('21:00 UTC-08:00');
		expect(body).toContain('Times in UTC-08:00 · Switch to UTC');
		expect(body).toContain('/users/alice/reports/2025?tz_offset=0');
		expect(body).toContain('/users/alice/reports/2024?tz_offset=-480');
		expect(body).toContain('/users/alice/reports/2026?tz_offset=-480');
		expect(body).toContain('Current');
	});

	it('renders a single unified empty-period panel when total_scrobbles is zero and inline fallback for partial empty lists', () => {
		const emptyReport = makeReport({
			total_scrobbles: 0,
			peak_hour_local: null,
			peak_hour_utc: null,
			peak_day_of_week_local: null,
			hour_of_day: new Array<number>(24).fill(0),
			day_of_week: new Array<number>(7).fill(0),
			top_artists: [],
			top_albums: [],
			top_tracks: []
		});
		const emptyHtml = render(ReportsPage, {
			props: {
				data: {
					profile: {
						username: 'alice',
						handle: '@alice@example.org',
						displayName: 'Alice',
						avatarUrl: null
					},
					isOwner: false,
					includeFollowersOnly: false,
					report: emptyReport,
					years: [2026],
					navigation: {
						period: 'week',
						currentRef: '2026-W52',
						prevRef: '2026-W51',
						nextRef: null,
						isCurrentPeriod: true
					},
					latestActive: { period: 'month', ref: '2026-11' },
					hasExplicitTzOffset: true,
					isYearInReviewRoute: false,
					publicOrigin: 'https://fediscrobble.app',
					viewer: null
				}
			}
		}).body;

		expect(emptyHtml).toContain('No plays recorded for this period');
		expect(emptyHtml).toContain('View previous period');
		expect(emptyHtml).toContain('Jump to latest active period');
		expect(emptyHtml).toContain(
			'/users/alice/reports?period=month&amp;ref=2026-11&amp;tz_offset=0'
		);
		expect(emptyHtml).not.toContain('Top artists');
		expect(emptyHtml).not.toContain('Top albums');
		expect(emptyHtml).not.toContain('Top tracks');

		const partialReport = makeReport({ top_albums: [] });
		const partialHtml = render(ReportsPage, {
			props: {
				data: {
					profile: {
						username: 'alice',
						handle: '@alice@example.org',
						displayName: 'Alice',
						avatarUrl: null
					},
					isOwner: false,
					includeFollowersOnly: false,
					report: partialReport,
					years: [2026],
					navigation: {
						period: 'week',
						currentRef: '2026-W52',
						prevRef: '2026-W51',
						nextRef: null,
						isCurrentPeriod: true
					},
					latestActive: { period: 'month', ref: '2026-12' },
					hasExplicitTzOffset: false,
					isYearInReviewRoute: false,
					publicOrigin: 'https://fediscrobble.app',
					viewer: null
				}
			}
		}).body;

		expect(partialHtml).toContain('Top artists');
		expect(partialHtml).toContain('No ranked albums in this period.');
	});
});
