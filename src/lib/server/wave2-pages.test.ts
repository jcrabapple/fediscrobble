import { beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { actors, apiTokens, localAccounts } from './db/schema';
import { hashScrobbleToken } from './auth';
import { recordScrobble } from './scrobble';
import { addActorEntityTags } from './tags';
import { GET as prefsGet, PATCH as prefsPatch } from '../../routes/api/settings/prefs/+server';
import { GET as chartsRoute } from '../../routes/users/[identifier]/charts/+server';
import { load as loadTagsPage } from '../../routes/tags/+page.server';
import { load as loadTagDetailPage } from '../../routes/tag/[tag]/+page.server';
import { load as loadUserTagsPage } from '../../routes/users/[identifier]/tags/+page.server';
import { load as loadReportsPage } from '../../routes/users/[identifier]/reports/+page.server';

let actorId: string;
let locals: App.Locals;
const token = 'tok_pages_actor_123456';

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/pagesactor',
			handle: '@pagesactor@fediscrobble.app',
			displayName: 'Pages Actor',
			isLocal: true
		})
		.returning();
	actorId = actor.id;
	const [account] = await db
		.insert(localAccounts)
		.values({
			actorId,
			username: 'pagesactor',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@pagesactor',
			accessToken: 'tok-pages-actor',
			prefsJson: '{}'
		})
		.returning();
	await db.insert(apiTokens).values({
		actorId,
		tokenHash: hashScrobbleToken(token),
		name: 'Pages Test'
	});
	locals = { user: { actor, account } };

	const DAY = 24 * 60 * 60 * 1000;
	const now = Date.now();
	// Current 7d window: Pages Artist x3
	for (const offsetDays of [0, 1, 2]) {
		await recordScrobble(actorId, {
			artistName: 'Pages Artist',
			trackName: 'Pages Track',
			albumName: 'Pages Album',
			listenedAt: new Date(now - offsetDays * DAY),
			skipFederation: true,
			skipStream: true,
			skipEditRules: true
		});
	}
	// Preceding 7d window: Pages Other x2 (rank 1), Pages Artist x1 (rank 2)
	await recordScrobble(actorId, {
		artistName: 'Pages Other',
		trackName: 'Other Track',
		albumName: 'Other Album',
		listenedAt: new Date(now - 8 * DAY),
		skipFederation: true,
		skipStream: true,
		skipEditRules: true
	});
	await recordScrobble(actorId, {
		artistName: 'Pages Other',
		trackName: 'Other Track',
		albumName: 'Other Album',
		listenedAt: new Date(now - 10 * DAY),
		skipFederation: true,
		skipStream: true,
		skipEditRules: true
	});
	await recordScrobble(actorId, {
		artistName: 'Pages Artist',
		trackName: 'Pages Track',
		albumName: 'Pages Album',
		listenedAt: new Date(now - 9 * DAY),
		skipFederation: true,
		skipStream: true,
		skipEditRules: true
	});

	addActorEntityTags({
		actorId,
		entityType: 'artist',
		artist: 'Pages Artist',
		tags: ['pages-public-tag'],
		visibility: 'public'
	});
	addActorEntityTags({
		actorId,
		entityType: 'artist',
		artist: 'Pages Artist',
		tags: ['pages-followers-tag'],
		visibility: 'followers'
	});
});

describe('settings preference API', () => {
	it('round-trips hide_from_neighbors and rejects invalid payloads', async () => {
		const unauth = await prefsGet({
			locals: { user: null }
		} as Parameters<typeof prefsGet>[0]);
		expect(unauth.status).toBe(401);

		const patch = await prefsPatch({
			locals,
			request: new Request('https://fediscrobble.app/api/settings/prefs', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ hide_from_neighbors: true })
			})
		} as Parameters<typeof prefsPatch>[0]);
		expect(patch.status).toBe(200);
		expect(patch.headers.get('cache-control')).toBe('private, no-store');
		expect(((await patch.json()) as { hide_from_neighbors: boolean }).hide_from_neighbors).toBe(
			true
		);

		const get = await prefsGet({ locals } as Parameters<typeof prefsGet>[0]);
		expect(get.status).toBe(200);
		expect(((await get.json()) as { hide_from_neighbors: boolean }).hide_from_neighbors).toBe(true);

		const bad = await prefsPatch({
			locals,
			request: new Request('https://fediscrobble.app/api/settings/prefs', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ hide_from_neighbors: 'yes' })
			})
		} as Parameters<typeof prefsPatch>[0]);
		expect(bad.status).toBe(400);

		// Restore
		await prefsPatch({
			locals,
			request: new Request('https://fediscrobble.app/api/settings/prefs', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ hide_from_neighbors: false })
			})
		} as Parameters<typeof prefsPatch>[0]);
	});
});

describe('Wave 2 pages and chart deltas', () => {
	it('returns rank delta fields from /users/[identifier]/charts?include_deltas=1', async () => {
		const res = await chartsRoute({
			params: { identifier: 'pagesactor' },
			url: new URL(
				'https://fediscrobble.app/users/pagesactor/charts?category=artists&period=7d&include_deltas=1'
			),
			locals: { user: null }
		} as Parameters<typeof chartsRoute>[0]);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			items: Array<{
				artistName: string;
				rank_delta: number | null;
				prev_rank: number | null;
				is_new: boolean;
				play_delta: number;
			}>;
		};
		const artist = body.items.find((i) => i.artistName === 'Pages Artist');
		expect(artist).toBeDefined();
		expect(artist?.prev_rank).toBe(2);
		expect(artist?.rank_delta).toBe(1);
		expect(artist?.is_new).toBe(false);
		expect(artist?.play_delta).toBe(2);
	});

	it('loads the global tags page with public tags only', async () => {
		const data = await loadTagsPage({
			url: new URL('https://fediscrobble.app/tags?q=pages')
		} as Parameters<typeof loadTagsPage>[0]);
		const result = data as {
			tags: Array<{ normalized_tag: string }>;
			totalTags: number;
		};
		expect(result.tags.some((t) => t.normalized_tag === 'pages-public-tag')).toBe(true);
		expect(result.tags.some((t) => t.normalized_tag === 'pages-followers-tag')).toBe(false);
	});

	it('404s tag detail pages for followers-only tags and renders public ones', async () => {
		let status = 0;
		try {
			await loadTagDetailPage({
				params: { tag: 'pages-followers-tag' },
				url: new URL('https://fediscrobble.app/tag/pages-followers-tag')
			} as Parameters<typeof loadTagDetailPage>[0]);
		} catch (err) {
			status = (err as { status?: number }).status ?? 0;
		}
		expect(status).toBe(404);

		const publicData = await loadTagDetailPage({
			params: { tag: 'pages-public-tag' },
			url: new URL('https://fediscrobble.app/tag/pages-public-tag')
		} as Parameters<typeof loadTagDetailPage>[0]);
		const publicResult = publicData as {
			normalizedTag: string;
			items: Array<{ artist: string; name: string }>;
		};
		expect(publicResult.normalizedTag).toBe('pages-public-tag');
		expect(publicResult.items.some((i) => i.artist === 'Pages Artist')).toBe(true);
	});

	it('gates followers-only tags on the profile tags page by viewer relationship', async () => {
		const anon = await loadUserTagsPage({
			params: { identifier: 'pagesactor' },
			url: new URL('https://fediscrobble.app/users/pagesactor/tags'),
			request: new Request('https://fediscrobble.app/users/pagesactor/tags'),
			locals: { user: null }
		} as Parameters<typeof loadUserTagsPage>[0]);
		const anonResult = anon as {
			includeFollowersOnly: boolean;
			tags: Array<{ normalized_tag: string }>;
		};
		expect(anonResult.includeFollowersOnly).toBe(false);
		expect(anonResult.tags.some((t) => t.normalized_tag === 'pages-followers-tag')).toBe(false);

		const owner = await loadUserTagsPage({
			params: { identifier: 'pagesactor' },
			url: new URL('https://fediscrobble.app/users/pagesactor/tags'),
			request: new Request('https://fediscrobble.app/users/pagesactor/tags'),
			locals
		} as Parameters<typeof loadUserTagsPage>[0]);
		const ownerResult = owner as {
			includeFollowersOnly: boolean;
			tags: Array<{ normalized_tag: string }>;
		};
		expect(ownerResult.includeFollowersOnly).toBe(true);
		expect(ownerResult.tags.some((t) => t.normalized_tag === 'pages-followers-tag')).toBe(true);
	});

	it('loads the listener reports page with clock, discovery and top entities', async () => {
		const data = await loadReportsPage({
			params: { identifier: 'pagesactor' },
			url: new URL('https://fediscrobble.app/users/pagesactor/reports?period=week'),
			request: new Request('https://fediscrobble.app/users/pagesactor/reports?period=week'),
			locals: { user: null }
		} as Parameters<typeof loadReportsPage>[0]);
		const result = data as {
			report: {
				period: string;
				total_scrobbles: number;
				hour_of_day: number[];
				day_of_week: number[];
				top_artists: Array<{ artist: string }>;
			};
		};
		expect(result.report.period).toBe('week');
		expect(result.report.total_scrobbles).toBeGreaterThanOrEqual(1);
		expect(result.report.hour_of_day).toHaveLength(24);
		expect(result.report.day_of_week).toHaveLength(7);
		expect(result.report.top_artists.length).toBeGreaterThanOrEqual(1);
	});
});
