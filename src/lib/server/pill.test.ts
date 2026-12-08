import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { recordScrobble, updateNowPlaying } from './scrobble';
import {
	GET as getAtRoute,
	POST as postAtRoute
} from '../../routes/api/v1/actors/[handle]/at/+server';
import {
	FediScrobbleClient,
	discoverFediScrobbleProfile
} from '../../../packages/fediscrobble-pill/index';

let pillActorId: string;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.snakepit.us/users/pilluser',
			handle: '@pilluser@fediscrobble.snakepit.us',
			displayName: 'Pill User',
			isLocal: true
		})
		.returning({ id: actors.id });

	pillActorId = actor.id;
	await db.insert(localAccounts).values({
		actorId: pillActorId,
		username: 'pilluser',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@pilluser',
		accessToken: 'tok_pill'
	});

	// Historical public play at 2026-12-08T15:00:00Z
	await recordScrobble(pillActorId, {
		artistName: 'Boards of Canada',
		trackName: 'Roygbiv',
		albumName: 'Music Has the Right to Children',
		listenedAt: new Date('2026-12-08T15:00:00Z'),
		visibility: 'public',
		skipFederation: true
	});

	// Historical followers-only play at 2026-12-08T14:00:00Z (must stay hidden)
	await recordScrobble(pillActorId, {
		artistName: 'Private Band',
		trackName: 'Hidden Demo',
		albumName: 'Vault',
		listenedAt: new Date('2026-12-08T14:00:00Z'),
		visibility: 'followers',
		skipFederation: true
	});

	// Live public now playing
	await updateNowPlaying(pillActorId, {
		artistName: 'Aphex Twin',
		trackName: 'Windowlicker',
		albumName: 'Windowlicker EP',
		durationMs: 360_000,
		visibility: 'public'
	});
});

describe('Post-time /api/v1/actors/{handle}/at endpoint', () => {
	it('matches closest public/unlisted play within +/-window, hides followers-only, and returns live nowPlaying', async () => {
		// Within 90s of historical public scrobble
		const hitUrl = new URL(
			'https://fediscrobble.snakepit.us/api/v1/actors/pilluser/at?ts=2026-12-08T15:01:30Z'
		);
		const hitRes = await getAtRoute({
			params: { handle: 'pilluser' },
			url: hitUrl
		} as Parameters<typeof getAtRoute>[0]);

		expect(hitRes.status).toBe(200);
		expect(hitRes.headers.get('access-control-allow-origin')).toBe('*');
		const hit = (await hitRes.json()) as {
			matched: boolean;
			live: boolean;
			track: string;
			artist: string;
			delta_seconds: number;
		};
		expect(hit).toMatchObject({
			matched: true,
			live: false,
			track: 'Roygbiv',
			artist: 'Boards of Canada',
			delta_seconds: 90
		});

		// Followers-only play at 14:00 must NOT match
		const privUrl = new URL(
			'https://fediscrobble.snakepit.us/api/v1/actors/pilluser/at?ts=2026-12-08T14:00:10Z'
		);
		const privRes = await getAtRoute({
			params: { handle: 'pilluser' },
			url: privUrl
		} as Parameters<typeof getAtRoute>[0]);
		const priv = (await privRes.json()) as { matched: boolean; track: string | null };
		expect(priv.matched).toBe(false);
		expect(priv.track).toBeNull();

		// Live post created right now resolves active now_playing
		const nowIso = new Date().toISOString();
		const liveUrl = new URL(
			`https://fediscrobble.snakepit.us/api/v1/actors/pilluser/at?ts=${encodeURIComponent(nowIso)}`
		);
		const liveRes = await getAtRoute({
			params: { handle: 'pilluser' },
			url: liveUrl
		} as Parameters<typeof getAtRoute>[0]);
		const live = (await liveRes.json()) as { matched: boolean; live: boolean; track: string };
		expect(live).toMatchObject({ matched: true, live: true, track: 'Windowlicker' });
	});

	it('supports batched POST /api/v1/actors/{handle}/at lookups for timelines', async () => {
		const req = new Request('https://fediscrobble.snakepit.us/api/v1/actors/pilluser/at', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				timestamps: ['2026-12-08T15:01:00Z', '2026-12-08T11:00:00Z'],
				window: 300
			})
		});

		const res = await postAtRoute({
			params: { handle: 'pilluser' },
			request: req,
			url: new URL(req.url)
		} as Parameters<typeof postAtRoute>[0]);

		expect(res.status).toBe(200);
		expect(res.headers.get('access-control-allow-origin')).toBe('*');
		const body = (await res.json()) as {
			results: Record<string, { track: string } | null>;
		};
		expect(body.results['2026-12-08T15:01:00Z']?.track).toBe('Roygbiv');
		expect(body.results['2026-12-08T11:00:00Z']).toBeNull();
	});
});

describe('fediscrobble-pill open-source client SDK', () => {
	it('discovers FediScrobble profiles from Mastodon account.fields HTML', () => {
		const profile = discoverFediScrobbleProfile([
			{
				name: 'Website',
				value: '<a href="https://jcrabapple.com" rel="me">jcrabapple.com</a>',
				verified_at: '2026-12-01T00:00:00Z'
			},
			{
				name: 'Listening',
				value:
					'<a href="https://fediscrobble.snakepit.us/users/jason" rel="me nofollow noopener">fediscrobble.snakepit.us/users/jason</a>',
				verified_at: '2026-12-08T12:00:00Z'
			}
		]);

		expect(profile).toEqual({
			origin: 'https://fediscrobble.snakepit.us',
			handle: 'jason',
			profileUrl: 'https://fediscrobble.snakepit.us/users/jason',
			verified: true
		});

		const shortProfile = discoverFediScrobbleProfile([
			{
				name: 'Listening',
				value: '<a href="https://fediscrobble.snakepit.us/@jason" rel="me">@jason</a>',
				verified_at: '2026-12-08T12:00:00Z'
			}
		]);
		expect(shortProfile?.handle).toBe('jason');

		const bioProfile = discoverFediScrobbleProfile([], {
			note: '<p>Scrobbling at <a href="https://fediscrobble.snakepit.us/@jcrabapple">@jcrabapple</a></p>'
		});
		expect(bioProfile?.handle).toBe('jcrabapple');

		expect(
			discoverFediScrobbleProfile(
				[{ name: 'Listening', value: 'https://fediscrobble.snakepit.us/users/jason' }],
				{ requireVerified: true }
			)
		).toBeNull();
	});

	it('coalesces concurrent timeline lookups into one batched POST request and caches results', async () => {
		const mockFetch = vi.fn<typeof fetch>((input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			expect(url).toBe('https://fediscrobble.snakepit.us/api/v1/actors/pilluser/at');
			expect(init?.method).toBe('POST');
			return Promise.resolve(
				new Response(
					JSON.stringify({
						actor: { url: 'https://fediscrobble.snakepit.us/users/pilluser' },
						results: {
							'2026-12-08T15:01:00Z': {
								matched: true,
								live: false,
								track: 'Roygbiv',
								artist: 'Boards of Canada',
								album: 'Music Has the Right to Children',
								cover_url: null,
								listened_at: '2026-12-08T15:00:00Z',
								delta_seconds: 60
							},
							'2026-12-08T11:00:00Z': null
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);
		});

		const client = new FediScrobbleClient({ fetchImpl: mockFetch, batchDelayMs: 5 });
		const profile = { origin: 'https://fediscrobble.snakepit.us', handle: 'pilluser' };

		// Fire two concurrent timeline card lookups
		const [first, second] = await Promise.all([
			client.getListeningAt(profile, '2026-12-08T15:01:00Z'),
			client.getListeningAt(profile, '2026-12-08T11:00:00Z')
		]);

		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(first?.track).toBe('Roygbiv');
		expect(second).toBeNull();

		// Subsequent lookup hits in-memory cache (still only 1 HTTP call total)
		const cached = await client.getListeningAt(profile, '2026-12-08T15:01:00Z');
		expect(cached?.track).toBe('Roygbiv');
		expect(mockFetch).toHaveBeenCalledTimes(1);
	});
});
