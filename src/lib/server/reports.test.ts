import { beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { render } from 'svelte/server';
import { db } from './db';
import { actors, apiTokens, localAccounts } from './db/schema';
import { hashScrobbleToken } from './auth';
import { recordScrobblesBatch } from './scrobble';
import { federation } from './federation';
import { _loadProfilePageData } from '../../routes/users/[identifier]/+page.server';
import ProfilePage from '../../routes/users/[identifier]/+page.svelte';
import {
	clearNeighborsCacheForTest,
	clearActorObsession,
	getActorActivity,
	getActorNeighbors,
	getActorObsessions,
	getActorReport,
	getProfileChartPageWithDeltas,
	parseReportWindow,
	parseTzOffsetMinutes,
	pickRandomEntity,
	setActorObsession
} from './reports';
import { GET as chartsApi } from '../../routes/api/v1/actors/[handle]/charts/+server';
import { GET as activityApi } from '../../routes/api/v1/actors/[handle]/activity/+server';
import { GET as reportApi } from '../../routes/api/v1/actors/[handle]/report/+server';
import { GET as neighborsApi } from '../../routes/api/v1/actors/[handle]/neighbors/+server';
import { GET as randomApi } from '../../routes/api/v1/mobile/random/+server';
import { GET as friendsApi } from '../../routes/api/v1/mobile/friends/+server';
import { GET as mobileObsessionApi } from '../../routes/api/v1/mobile/obsession/+server';
import { GET as webObsessionApi, PUT as putObsessionApi } from '../../routes/api/obsession/+server';
import { PATCH as prefsPatchApi } from '../../routes/api/settings/prefs/+server';

vi.mock('$app/state', () => ({
	page: { url: new URL('https://fediscrobble.app/users/rep_main'), params: {}, state: {} }
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	invalidateAll: vi.fn(),
	replaceState: vi.fn(),
	beforeNavigate: vi.fn()
}));
vi.mock('$app/forms', () => ({ enhance: () => ({}) }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date();

let mainId: string;
let neighborId: string;
let neighborLocals: App.Locals;
let hiddenId: string;
let mainToken: string;
let mainLocals: App.Locals;

async function seedActor(
	username: string,
	handle: string,
	displayName: string,
	prefsJson?: string
) {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: `https://fediscrobble.app/users/${username}`,
			handle,
			displayName,
			isLocal: true
		})
		.returning();
	const [account] = await db
		.insert(localAccounts)
		.values({
			actorId: actor.id,
			username,
			instanceDomain: 'mastodon.social',
			mastodonActorUri: `https://mastodon.social/@${username}`,
			accessToken: `tok-${username}`,
			prefsJson: prefsJson ?? '{}'
		})
		.returning();
	return { actor, account };
}

async function addPlay(
	actorId: string,
	artistName: string,
	trackName: string,
	albumName: string,
	listenedAt: Date,
	visibility: 'public' | 'unlisted' | 'followers' = 'public'
) {
	await recordScrobblesBatch(
		actorId,
		[
			{
				artistName,
				trackName,
				albumName,
				listenedAt,
				visibility,
				skipFederation: true,
				skipStream: true,
				skipEditRules: true
			}
		],
		{ skipArtworkLookup: true }
	);
}

beforeAll(async () => {
	const main = await seedActor('rep_main', '@rep_main@fediscrobble.app', 'Report Main');
	mainId = main.actor.id;
	mainLocals = { user: { actor: main.actor, account: main.account } };
	mainToken = 'tok_rep_main_123456';
	await db.insert(apiTokens).values({
		actorId: mainId,
		tokenHash: hashScrobbleToken(mainToken),
		name: 'Reports Test'
	});

	const neighbor = await seedActor(
		'rep_neighbor',
		'@rep_neighbor@fediscrobble.app',
		'Report Neighbor'
	);
	neighborId = neighbor.actor.id;
	neighborLocals = { user: { actor: neighbor.actor, account: neighbor.account } };

	const hidden = await seedActor(
		'rep_hidden',
		'@rep_hidden@fediscrobble.app',
		'Report Hidden',
		JSON.stringify({ hideFromNeighbors: true })
	);
	hiddenId = hidden.actor.id;

	// Current 7d window (relative to NOW): Alpha x3, Beta x2
	await addPlay(mainId, 'Alpha', 'Alpha One', 'Alpha Album', new Date(NOW.getTime() - 1 * DAY_MS));
	await addPlay(mainId, 'Alpha', 'Alpha Two', 'Alpha Album', new Date(NOW.getTime() - 2 * DAY_MS));
	await addPlay(mainId, 'Alpha', 'Alpha One', 'Alpha Album', new Date(NOW.getTime() - 3 * DAY_MS));
	await addPlay(mainId, 'Beta', 'Beta One', 'Beta Album', new Date(NOW.getTime() - 4 * DAY_MS));
	await addPlay(mainId, 'Beta', 'Beta One', 'Beta Album', new Date(NOW.getTime() - 5 * DAY_MS));
	// Preceding 7d window: Beta x3 (rank 1), Alpha x1 (rank 2)
	await addPlay(mainId, 'Beta', 'Beta One', 'Beta Album', new Date(NOW.getTime() - 8 * DAY_MS));
	await addPlay(mainId, 'Beta', 'Beta One', 'Beta Album', new Date(NOW.getTime() - 9 * DAY_MS));
	await addPlay(mainId, 'Beta', 'Beta One', 'Beta Album', new Date(NOW.getTime() - 10 * DAY_MS));
	await addPlay(mainId, 'Alpha', 'Alpha One', 'Alpha Album', new Date(NOW.getTime() - 11 * DAY_MS));
	// New artist only in current window
	await addPlay(mainId, 'Gamma', 'Gamma One', 'Gamma Album', new Date(NOW.getTime() - 6 * DAY_MS));

	// Neighbor shares Alpha + Gamma and adds Delta; hidden actor shares Alpha too
	await addPlay(
		neighborId,
		'Alpha',
		'Alpha One',
		'Alpha Album',
		new Date(NOW.getTime() - 1 * DAY_MS)
	);
	await addPlay(
		neighborId,
		'Gamma',
		'Gamma One',
		'Gamma Album',
		new Date(NOW.getTime() - 2 * DAY_MS)
	);
	await addPlay(
		neighborId,
		'Delta',
		'Delta One',
		'Delta Album',
		new Date(NOW.getTime() - 3 * DAY_MS)
	);
	await addPlay(
		hiddenId,
		'Alpha',
		'Alpha One',
		'Alpha Album',
		new Date(NOW.getTime() - 1 * DAY_MS)
	);
	await addPlay(
		hiddenId,
		'Alpha',
		'Alpha Two',
		'Alpha Album',
		new Date(NOW.getTime() - 2 * DAY_MS)
	);
	await addPlay(
		hiddenId,
		'HiddenOnly',
		'Hidden Song',
		'Hidden Album',
		new Date(NOW.getTime() - 3 * DAY_MS)
	);
});

describe('rank deltas and listening activity', () => {
	it('computes prev_rank, rank_delta, play_delta and is_new for chart items', async () => {
		const page = await getProfileChartPageWithDeltas(mainId, {
			category: 'artists',
			period: '7d',
			includeDeltas: true,
			now: NOW
		});
		const alpha = page.items.find((i) => (i as { artistName: string }).artistName === 'Alpha');
		const beta = page.items.find((i) => (i as { artistName: string }).artistName === 'Beta');
		const gamma = page.items.find((i) => (i as { artistName: string }).artistName === 'Gamma');

		expect(alpha).toBeDefined();
		expect(beta).toBeDefined();
		expect(gamma).toBeDefined();

		const a = alpha as unknown as {
			rank: number;
			prev_rank: number | null;
			rank_delta: number | null;
			prev_plays: number;
			play_delta: number;
			is_new: boolean;
		};
		expect(a.rank).toBe(1);
		expect(a.prev_rank).toBe(2);
		expect(a.rank_delta).toBe(1);
		expect(a.prev_plays).toBe(1);
		expect(a.play_delta).toBe(2);
		expect(a.is_new).toBe(false);

		const b = beta as unknown as typeof a;
		expect(b.prev_rank).toBe(1);
		expect(b.rank_delta).toBe(-1);

		const g = gamma as unknown as typeof a;
		expect(g.prev_rank).toBeNull();
		expect(g.rank_delta).toBeNull();
		expect(g.is_new).toBe(true);

		// period=all never returns deltas
		const allPage = await getProfileChartPageWithDeltas(mainId, {
			category: 'artists',
			period: 'all',
			includeDeltas: true,
			now: NOW
		});
		expect((allPage.items[0] as unknown as { rank_delta: number | null }).rank_delta).toBeNull();
	});

	it('builds the scrobble clock, timeline and discovery stats with timezone offsets', async () => {
		const utc = await getActorActivity(mainId, { period: '7d', now: NOW, tzOffsetMinutes: 0 });
		expect(utc.total_scrobbles).toBe(6);
		expect(utc.hour_of_day.reduce((a, b) => a + b, 0)).toBe(6);
		expect(utc.day_of_week.reduce((a, b) => a + b, 0)).toBe(6);
		expect(utc.timeline.length).toBeGreaterThanOrEqual(7);
		expect(utc.discovery.total_artists).toBe(3);
		expect(utc.discovery.new_artists).toBe(1);
		expect(utc.discovery.artist_discovery_pct).toBe(33);

		// +600 minutes shifts every play into a different local hour bucket
		const utcHour = new Date(NOW.getTime() - DAY_MS).getUTCHours();
		expect(utc.hour_of_day[utcHour]).toBe(6);
		const shifted = await getActorActivity(mainId, {
			period: '7d',
			now: NOW,
			tzOffsetMinutes: 600
		});
		expect(shifted.tz_offset_minutes).toBe(600);
		expect(shifted.hour_of_day[(utcHour + 10) % 24]).toBe(6);
		expect(shifted.hour_of_day[utcHour]).toBe(0);
		expect(parseTzOffsetMinutes('9999')).toBe(840);
		expect(parseTzOffsetMinutes('-9999')).toBe(-840);
	});

	it('exposes charts and activity HTTP endpoints with public CORS', async () => {
		const charts = await chartsApi({
			params: { handle: 'rep_main' },
			request: new Request(
				'https://fediscrobble.app/api/v1/actors/rep_main/charts?category=artists&period=30d&include_deltas=1'
			),
			url: new URL(
				'https://fediscrobble.app/api/v1/actors/rep_main/charts?category=artists&period=30d&include_deltas=1'
			),
			locals: { user: null }
		} as Parameters<typeof chartsApi>[0]);
		expect(charts.status).toBe(200);
		expect(charts.headers.get('access-control-allow-origin')).toBe('*');
		const chartsBody = (await charts.json()) as { items: Array<{ prev_rank?: number | null }> };
		expect(chartsBody.items.length).toBeGreaterThan(0);
		expect('prev_rank' in chartsBody.items[0]).toBe(true);

		const activity = await activityApi({
			params: { handle: 'rep_main' },
			request: new Request(
				'https://fediscrobble.app/api/v1/actors/rep_main/activity?period=7d&tz_offset=0'
			),
			url: new URL(
				'https://fediscrobble.app/api/v1/actors/rep_main/activity?period=7d&tz_offset=0'
			),
			locals: { user: null }
		} as Parameters<typeof activityApi>[0]);
		expect(activity.status).toBe(200);
		const activityBody = (await activity.json()) as { hour_of_day: number[] };
		expect(activityBody.hour_of_day).toHaveLength(24);
	});
});

describe('weekly, monthly and yearly reports (PC-5 timezone)', () => {
	it('parses ISO week, month and year references deterministically', () => {
		const week = parseReportWindow('week', '2026-W01', NOW);
		expect(week.ref).toBe('2026-W01');
		expect(week.from.toISOString()).toBe('2025-12-29T00:00:00.000Z');
		expect(week.to.toISOString()).toBe('2026-01-05T00:00:00.000Z');

		const month = parseReportWindow('month', '2026-03', NOW);
		expect(month.from.toISOString()).toBe('2026-03-01T00:00:00.000Z');
		expect(month.to.toISOString()).toBe('2026-04-01T00:00:00.000Z');

		const year = parseReportWindow('year', '2025', NOW);
		expect(year.from.toISOString()).toBe('2025-01-01T00:00:00.000Z');
		expect(year.to.toISOString()).toBe('2026-01-01T00:00:00.000Z');
	});

	it('returns peak_hour_local / peak_day_of_week_local across a non-UTC midnight boundary', async () => {
		// 2026-03-01T23:30Z is Sunday 23:30 UTC but Monday 00:30 at UTC+1
		await addPlay(mainId, 'Tz Artist', 'Tz Song', 'Tz Album', new Date('2026-03-01T23:30:00.000Z'));

		const utcReport = await getActorReport(mainId, {
			period: 'month',
			ref: '2026-03',
			tzOffsetMinutes: 0,
			now: NOW
		});
		expect(utcReport.total_scrobbles).toBe(1);
		expect(utcReport.peak_hour_utc).toBe(23);
		expect(utcReport.peak_day_of_week).toBe(0);
		expect(utcReport.peak_hour_local).toBe(23);
		expect(utcReport.peak_day_of_week_local).toBe(0);

		const plusOne = await getActorReport(mainId, {
			period: 'month',
			ref: '2026-03',
			tzOffsetMinutes: 60,
			now: NOW
		});
		expect(plusOne.peak_hour_utc).toBe(23);
		expect(plusOne.peak_day_of_week).toBe(0);
		expect(plusOne.peak_hour_local).toBe(0);
		expect(plusOne.peak_day_of_week_local).toBe(1);

		const minusTwo = await getActorReport(mainId, {
			period: 'month',
			ref: '2026-03',
			tzOffsetMinutes: -120,
			now: NOW
		});
		expect(minusTwo.peak_hour_local).toBe(21);
		expect(minusTwo.peak_day_of_week_local).toBe(0);
	});

	it('aggregates totals, previous period, streaks, discovery and top entities', async () => {
		await addPlay(mainId, 'Tz Artist', 'Tz Song', 'Tz Album', new Date('2026-03-02T10:00:00.000Z'));
		await addPlay(mainId, 'Tz Artist', 'Tz Song', 'Tz Album', new Date('2026-03-03T10:00:00.000Z'));
		await addPlay(
			mainId,
			'Other Tz',
			'Other Tz Song',
			'Other Tz Album',
			new Date('2026-03-05T10:00:00.000Z')
		);
		await addPlay(
			mainId,
			'Prev Month',
			'Prev Song',
			'Prev Album',
			new Date('2026-02-15T10:00:00.000Z')
		);

		const report = await getActorReport(mainId, {
			period: 'month',
			ref: '2026-03',
			tzOffsetMinutes: 0,
			now: NOW
		});
		expect(report.total_scrobbles).toBe(4);
		expect(report.prev_total_scrobbles).toBe(1);
		expect(report.active_days).toBe(4);
		expect(report.longest_streak_days).toBe(3);
		expect(report.top_artists[0]?.artist).toBe('Tz Artist');
		expect(report.top_artists[0]?.plays).toBe(3);
		expect(report.top_tracks[0]?.track).toBe('Tz Song');
		expect(report.discovery.total_artists).toBeGreaterThanOrEqual(2);
		expect(report.timeline.length).toBeGreaterThan(0);

		const reportRes = await reportApi({
			params: { handle: 'rep_main' },
			request: new Request(
				'https://fediscrobble.app/api/v1/actors/rep_main/report?period=month&ref=2026-03'
			),
			url: new URL(
				'https://fediscrobble.app/api/v1/actors/rep_main/report?period=month&ref=2026-03'
			),
			locals: { user: null }
		} as Parameters<typeof reportApi>[0]);
		expect(reportRes.status).toBe(200);
		const reportBody = (await reportRes.json()) as { ref: string; total_scrobbles: number };
		expect(reportBody.ref).toBe('2026-03');
		expect(reportBody.total_scrobbles).toBe(4);
	});
});

describe('random picker, obsessions and neighbors', () => {
	it('picks uniform random entities and honours tag filters', async () => {
		const pick = await pickRandomEntity(mainId, { type: 'artist', period: 'all', rng: () => 0 });
		expect(pick).not.toBeNull();
		expect(pick?.type).toBe('artist');
		expect(pick?.entity_url).toContain('/artist/');

		const empty = await pickRandomEntity(mainId, {
			type: 'track',
			period: 'all',
			tag: 'no-such-tag'
		});
		expect(empty).toBeNull();

		const randomRes = await randomApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/random?type=track', {
				headers: { Authorization: `Token ${mainToken}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/random?type=track')
		} as Parameters<typeof randomApi>[0]);
		expect(randomRes.status).toBe(200);
		expect(randomRes.headers.get('cache-control')).toBe('private, no-store');

		const randomUnauth = await randomApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/random?type=track'),
			url: new URL('https://fediscrobble.app/api/v1/mobile/random?type=track')
		} as Parameters<typeof randomApi>[0]);
		expect(randomUnauth.status).toBe(401);
		expect(randomUnauth.headers.get('cache-control')).toBe('private, no-store');
	});

	it('sets, hides by visibility and clears obsessions while mirroring featured item', async () => {
		const active = setActorObsession(mainId, {
			artist: 'Obsession Artist',
			track: 'Obsession Track',
			album: 'Obsession Album',
			reason: 'On repeat',
			visibility: 'public'
		});
		expect(active.active).toBe(true);
		expect(active.track).toBe('Obsession Track');

		const [actorRow] = await db
			.select({ featuredItemJson: actors.featuredItemJson })
			.from(actors)
			.where(eq(actors.id, mainId));
		expect(actorRow?.featuredItemJson).toContain('Obsession Track');

		const own = getActorObsessions(mainId, { includeHistory: true, includeFollowersOnly: true });
		expect(own.active?.track).toBe('Obsession Track');

		// A followers-only obsession is not visible to a non-follower viewer
		const followersOnly = setActorObsession(mainId, {
			artist: 'Secret Artist',
			track: 'Secret Track',
			visibility: 'followers'
		});
		expect(followersOnly.visibility).toBe('followers');

		// Non-follower view must hide the followers-only obsession and its mirror
		const nonFollower = getActorObsessions(mainId, {
			includeHistory: true,
			includeFollowersOnly: false
		});
		expect(nonFollower.active).toBeNull();
		expect(nonFollower.history.some((o) => o.track === 'Secret Track')).toBe(false);
		const [actorAfterFollowers] = await db
			.select({ featuredItemJson: actors.featuredItemJson })
			.from(actors)
			.where(eq(actors.id, mainId));
		expect(actorAfterFollowers?.featuredItemJson ?? '').not.toContain('Secret Track');

		const webGet = await webObsessionApi({
			locals: mainLocals
		} as Parameters<typeof webObsessionApi>[0]);
		expect(webGet.status).toBe(200);
		expect(webGet.headers.get('cache-control')).toBe('private, no-store');

		const webPut = await putObsessionApi({
			locals: mainLocals,
			request: new Request('https://fediscrobble.app/api/obsession', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ artist: 'Web Artist', track: 'Web Track' })
			})
		} as Parameters<typeof putObsessionApi>[0]);
		expect(webPut.status).toBe(200);

		const mobileGet = await mobileObsessionApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/obsession', {
				headers: { Authorization: `Token ${mainToken}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/obsession')
		} as Parameters<typeof mobileObsessionApi>[0]);
		expect(mobileGet.status).toBe(200);
		expect(mobileGet.headers.get('cache-control')).toBe('private, no-store');

		const cleared = clearActorObsession(mainId);
		expect(cleared.ended).toBeGreaterThanOrEqual(1);
		const after = getActorObsessions(mainId, { includeHistory: true, includeFollowersOnly: true });
		expect(after.active).toBeNull();

		const [actorAfter] = await db
			.select({ featuredItemJson: actors.featuredItemJson })
			.from(actors)
			.where(eq(actors.id, mainId));
		expect(actorAfter?.featuredItemJson).toBeNull();
	});

	it('computes neighbors with compatibility scores, recommendations and hideFromNeighbors opt-out', async () => {
		clearNeighborsCacheForTest();
		const result = await getActorNeighbors(mainId, { period: 'all', limit: 10, now: NOW });
		const handles = result.neighbors.map((n) => n.handle);
		expect(handles).toContain('@rep_neighbor@fediscrobble.app');
		expect(handles).not.toContain('@rep_hidden@fediscrobble.app');

		const neighbor = result.neighbors.find((n) => n.handle === '@rep_neighbor@fediscrobble.app');
		expect(neighbor?.score).toBeGreaterThan(0);
		expect(neighbor?.shared_artists).toContain('Alpha');
		expect(neighbor?.label).toBeTruthy();

		const recArtists = result.recommendations.map((r) => r.artist);
		expect(recArtists).toContain('Delta');
		expect(recArtists).not.toContain('HiddenOnly');

		const deltaRec = result.recommendations.find((r) => r.artist === 'Delta');
		expect(deltaRec?.neighbor_handles).toEqual(['@rep_neighbor@fediscrobble.app']);
		expect(deltaRec?.neighbor_refs).toEqual([
			{
				handle: '@rep_neighbor@fediscrobble.app',
				username: 'rep_neighbor',
				display_name: 'Report Neighbor'
			}
		]);

		const neighborsRes = await neighborsApi({
			params: { handle: 'rep_main' },
			request: new Request('https://fediscrobble.app/api/v1/actors/rep_main/neighbors?period=all'),
			url: new URL('https://fediscrobble.app/api/v1/actors/rep_main/neighbors?period=all'),
			locals: { user: null }
		} as Parameters<typeof neighborsApi>[0]);
		expect(neighborsRes.status).toBe(200);
		const body = (await neighborsRes.json()) as {
			neighbors: Array<{ handle: string }>;
			recommendations: Array<{
				artist: string;
				neighbor_handles: string[];
				neighbor_refs: Array<{ handle: string; username: string | null; display_name: string }>;
			}>;
		};
		expect(body.neighbors.some((n) => n.handle === '@rep_hidden@fediscrobble.app')).toBe(false);
		const apiDeltaRec = body.recommendations.find((r) => r.artist === 'Delta');
		expect(apiDeltaRec?.neighbor_handles).toEqual(['@rep_neighbor@fediscrobble.app']);
		expect(apiDeltaRec?.neighbor_refs).toEqual([
			{
				handle: '@rep_neighbor@fediscrobble.app',
				username: 'rep_neighbor',
				display_name: 'Report Neighbor'
			}
		]);

		// Mobile friends endpoint wraps getFriendsFeed with no-store
		const friendsRes = await friendsApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/friends', {
				headers: { Authorization: `Token ${mainToken}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/friends')
		} as Parameters<typeof friendsApi>[0]);
		expect(friendsRes.status).toBe(200);
		expect(friendsRes.headers.get('cache-control')).toBe('private, no-store');
	});
});

describe('obsession privacy and featured-pin preservation', () => {
	it('never leaks a followers-only obsession to anonymous profile HTML, data island, or /featured', async () => {
		clearActorObsession(mainId);
		await db.update(actors).set({ featuredItemJson: null }).where(eq(actors.id, mainId));

		const secret = setActorObsession(mainId, {
			artist: 'Secret Obsession Artist',
			track: 'Secret Obsession Track',
			album: 'Secret Obsession Album',
			reason: 'Secret Reason',
			visibility: 'followers'
		});
		expect(secret.visibility).toBe('followers');

		const [actorRow] = await db
			.select({ featuredItemJson: actors.featuredItemJson })
			.from(actors)
			.where(eq(actors.id, mainId));
		expect(actorRow?.featuredItemJson).toBeNull();

		const anonObsessions = getActorObsessions(mainId, {
			includeHistory: true,
			includeFollowersOnly: false
		});
		expect(anonObsessions.active).toBeNull();
		expect(anonObsessions.history.some((o) => o.track === 'Secret Obsession Track')).toBe(false);

		const ownerObsessions = getActorObsessions(mainId, {
			includeHistory: true,
			includeFollowersOnly: true
		});
		expect(ownerObsessions.active?.track).toBe('Secret Obsession Track');

		const anonLocals = { user: null } as unknown as App.Locals;
		const anonData = await _loadProfilePageData({
			identifier: 'rep_main',
			url: new URL('https://fediscrobble.app/users/rep_main'),
			locals: anonLocals
		});
		expect(anonData.featured).toBeNull();
		const serialized = JSON.stringify(anonData);
		expect(serialized).not.toContain('Secret Obsession Artist');
		expect(serialized).not.toContain('Secret Obsession Track');
		expect(serialized).not.toContain('Secret Obsession Album');
		expect(serialized).not.toContain('Secret Reason');

		const html = render(ProfilePage, { props: { data: { ...anonData, viewer: null } } }).body;
		expect(html).not.toContain('Secret Obsession Artist');
		expect(html).not.toContain('Secret Obsession Track');
		expect(html).not.toContain('Secret Reason');
		expect(html).not.toContain('Pinned obsession');

		const featuredRes = await federation.fetch(
			new Request('https://fediscrobble.app/users/rep_main/featured', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(featuredRes.status).toBe(200);
		const featuredText = await featuredRes.text();
		expect(featuredText).not.toContain('Secret Obsession Artist');
		expect(featuredText).not.toContain('Secret Obsession Track');
		expect(featuredText).not.toContain('Secret Reason');

		const actorRes = await federation.fetch(
			new Request('https://fediscrobble.app/users/rep_main', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(actorRes.status).toBe(200);
		const actorText = await actorRes.text();
		expect(actorText).not.toContain('Secret Obsession Track');
		expect(actorText).not.toContain('Secret Reason');

		clearActorObsession(mainId);
	});

	it('mirrors public obsessions as track FeaturedPins, preserves manual pins, and clears only matching pins', async () => {
		clearActorObsession(mainId);
		const manualPin = {
			type: 'album',
			title: 'Manual Pin Album',
			subtitle: 'Manual Pin Artist'
		};
		await db
			.update(actors)
			.set({ featuredItemJson: JSON.stringify(manualPin) })
			.where(eq(actors.id, mainId));

		const readFeatured = async () =>
			(
				await db
					.select({ featuredItemJson: actors.featuredItemJson })
					.from(actors)
					.where(eq(actors.id, mainId))
			)[0]?.featuredItemJson ?? null;

		setActorObsession(mainId, {
			artist: 'Mirror Artist',
			track: 'Mirror Track',
			album: 'Mirror Album',
			reason: 'Mirror Reason',
			visibility: 'public'
		});
		expect(await readFeatured()).toBe(JSON.stringify(manualPin));

		clearActorObsession(mainId);
		expect(await readFeatured()).toBe(JSON.stringify(manualPin));

		// With no manual pin, a public obsession mirrors as a valid FeaturedPin track
		await db.update(actors).set({ featuredItemJson: null }).where(eq(actors.id, mainId));
		setActorObsession(mainId, {
			artist: 'Mirror Artist',
			track: 'Mirror Track',
			album: 'Mirror Album',
			reason: 'Mirror Reason',
			visibility: 'public'
		});
		const mirrored = await readFeatured();
		expect(mirrored).toBe(
			JSON.stringify({
				type: 'track',
				title: 'Mirror Track',
				subtitle: 'Mirror Artist — Mirror Reason'
			})
		);

		const anonLocals = { user: null } as unknown as App.Locals;
		const profileData = await _loadProfilePageData({
			identifier: 'rep_main',
			url: new URL('https://fediscrobble.app/users/rep_main'),
			locals: anonLocals
		});
		expect(profileData.featured).toEqual({
			type: 'track',
			title: 'Mirror Track',
			subtitle: 'Mirror Artist — Mirror Reason'
		});
		const html = render(ProfilePage, { props: { data: { ...profileData, viewer: null } } }).body;
		expect(html).toContain('Current obsession');
		expect(html).toContain('Mirror Track');
		expect(html).toContain('Mirror Artist');
		expect(html).toContain('Mirror Reason');
		expect(html).not.toContain('Pinned track:');
		expect(html).not.toContain('Pinned obsession');

		clearActorObsession(mainId);
		expect(await readFeatured()).toBeNull();

		// Unlisted obsessions also mirror as track pins (spec §3.6 public/unlisted)
		setActorObsession(mainId, {
			artist: 'Unlisted Artist',
			track: 'Unlisted Track',
			visibility: 'unlisted'
		});
		expect(await readFeatured()).toBe(
			JSON.stringify({ type: 'track', title: 'Unlisted Track', subtitle: 'Unlisted Artist' })
		);
		clearActorObsession(mainId);
		expect(await readFeatured()).toBeNull();
	});

	it('invalidates neighborCache immediately when hide_from_neighbors changes via /api/settings/prefs', async () => {
		clearNeighborsCacheForTest();

		const initial = await getActorNeighbors(mainId, { period: 'all', limit: 10, now: NOW });
		expect(initial.neighbors.some((n) => n.handle === '@rep_neighbor@fediscrobble.app')).toBe(true);

		const hideRes = await prefsPatchApi({
			locals: neighborLocals,
			request: new Request('https://fediscrobble.app/api/settings/prefs', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ hide_from_neighbors: true })
			})
		} as Parameters<typeof prefsPatchApi>[0]);
		expect(hideRes.status).toBe(200);

		const afterHide = await getActorNeighbors(mainId, { period: 'all', limit: 10, now: NOW });
		expect(afterHide.neighbors.some((n) => n.handle === '@rep_neighbor@fediscrobble.app')).toBe(
			false
		);

		const showRes = await prefsPatchApi({
			locals: neighborLocals,
			request: new Request('https://fediscrobble.app/api/settings/prefs', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ hide_from_neighbors: false })
			})
		} as Parameters<typeof prefsPatchApi>[0]);
		expect(showRes.status).toBe(200);

		const afterShow = await getActorNeighbors(mainId, { period: 'all', limit: 10, now: NOW });
		expect(afterShow.neighbors.some((n) => n.handle === '@rep_neighbor@fediscrobble.app')).toBe(
			true
		);
	});
});
