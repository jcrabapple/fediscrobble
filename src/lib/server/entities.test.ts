import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from './db';
import { actors, apiTokens, entityMetadata, localAccounts } from './db/schema';
import { hashScrobbleToken } from './auth';
import { INSTANCE_ACTOR_IDENTIFIER } from './federation';
import {
	getAlbumEntityInfo,
	getArtistEntityInfo,
	getGlobalLeaderboard,
	getGlobalListensPage,
	getTrackEntityInfo,
	parseEntityScope,
	resolveCachedEntityMetadata,
	sanitizeHttpsUrl,
	searchAll,
	stripHtmlTags,
	waitForPendingEntityMetadataRefreshesForTest
} from './entities';
import { recordLbFeedback } from './listenbrainz';
import { normalizeKeyPart, setMusicBrainzRateLimitMsForTest } from './metadata';
import { getActorCalendarMonths, recordScrobble } from './scrobble';
import { getGlobalDiscovery } from './social';
import { load as loadArtistPage } from '../../routes/artist/[artist]/+page.server';
import { load as loadAlbumPage } from '../../routes/album/[artist]/[album]/+page.server';
import {
	actions as trackPageActions,
	load as loadTrackPage
} from '../../routes/track/[artist]/[track]/+page.server';
import {
	GET as getArtistApi,
	OPTIONS as optionsArtistApi
} from '../../routes/api/v1/entities/artist/[artist]/+server';
import { GET as getAlbumApi } from '../../routes/api/v1/entities/album/[artist]/[album]/+server';
import { GET as getTrackApi } from '../../routes/api/v1/entities/track/[artist]/[track]/+server';
import { GET as getLeaderboardApi } from '../../routes/api/v1/leaderboard/+server';
import { GET as getListensApi } from '../../routes/api/v1/listens/+server';
import { GET as getSearchApi } from '../../routes/api/v1/search/+server';
import { GET as getWellKnown } from '../../routes/.well-known/fediscrobble/+server';
import {
	albumHref,
	artistHref,
	buildEntityViewHref,
	listenPermalinkHref,
	tagHref,
	trackHref,
	viewerLibraryEntityHref
} from '#lib/entity-urls';

let aliceActorId: string;
let bobActorId: string;
let aliceLocals: App.Locals;
let bobLocals: App.Locals;
const aliceMobileToken = 'tok_ent_alice_mobile_123';
const anonLocals = { user: null } as unknown as App.Locals;

beforeAll(async () => {
	const [alice] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/entalice',
			handle: '@entalice@fediscrobble.app',
			displayName: 'Entity Alice',
			isLocal: true
		})
		.returning();
	aliceActorId = alice.id;

	const [aliceAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: aliceActorId,
			username: 'entalice',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@entalice',
			accessToken: 'tok-ent-alice'
		})
		.returning();

	await db.insert(apiTokens).values({
		actorId: aliceActorId,
		tokenHash: hashScrobbleToken(aliceMobileToken),
		name: 'Pixel Test'
	});

	aliceLocals = { user: { actor: alice, account: aliceAccount } };

	const [bob] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/entbob',
			handle: '@entbob@fediscrobble.app',
			displayName: 'Entity Bob',
			isLocal: true
		})
		.returning();
	bobActorId = bob.id;

	const [bobAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: bobActorId,
			username: 'entbob',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@entbob',
			accessToken: 'tok-ent-bob'
		})
		.returning();

	bobLocals = { user: { actor: bob, account: bobAccount } };

	// Also seed the internal instance actor to ensure search never returns it
	await db
		.insert(actors)
		.values({
			uri: `https://fediscrobble.app/users/${INSTANCE_ACTOR_IDENTIFIER}`,
			handle: `@${INSTANCE_ACTOR_IDENTIFIER}@fediscrobble.app`,
			displayName: 'FediScrobble Instance',
			isLocal: true
		})
		.onConflictDoNothing({ target: actors.uri });

	const now = Date.now();
	const hourMs = 3600_000;
	const dayMs = 24 * hourMs;

	// Public scrobbles across Unicode & multiple periods (unique names avoid cross-file test pollution)
	await recordScrobble(aliceActorId, {
		artistName: 'Björk Wave1',
		trackName: 'Jóga Wave1',
		albumName: 'Homogenic Wave1',
		durationMs: 305_000,
		visibility: 'public',
		listenedAt: new Date(now - 30 * 60_000), // today
		skipFederation: true,
		skipStream: true
	});
	await recordScrobble(bobActorId, {
		artistName: 'Björk Wave1',
		trackName: 'Bachelorette Wave1',
		albumName: 'Homogenic Wave1',
		durationMs: 312_000,
		visibility: 'public',
		listenedAt: new Date(now - 2 * dayMs), // week
		skipFederation: true,
		skipStream: true
	});
	await recordScrobble(aliceActorId, {
		artistName: 'Boards of Canada Wave1',
		trackName: 'Roygbiv Wave1',
		albumName: 'Music Has the Right to Children Wave1',
		durationMs: 151_000,
		visibility: 'public',
		listenedAt: new Date(now - 15 * dayMs), // month (not week)
		skipFederation: true,
		skipStream: true
	});
	await recordScrobble(aliceActorId, {
		artistName: 'Boards of Canada Wave1',
		trackName: 'Aquarius Wave1',
		albumName: 'Music Has the Right to Children Wave1',
		visibility: 'unlisted',
		listenedAt: new Date(now - 10 * dayMs),
		skipFederation: true,
		skipStream: true
	});
	for (let i = 0; i < 6; i += 1) {
		await recordScrobble(aliceActorId, {
			artistName: 'Old Archive Band',
			trackName: `Old Archive Song ${i}`,
			albumName: 'Old Archive LP',
			visibility: 'public',
			listenedAt: new Date(now - 120 * dayMs + i * 300_000), // all_time only
			skipFederation: true,
			skipStream: true
		});
	}

	// Followers-only plays: one on a shared artist, one on a completely private entity
	await recordScrobble(aliceActorId, {
		artistName: 'Björk Wave1',
		trackName: 'Private Bjork Track',
		albumName: 'Homogenic Wave1',
		visibility: 'followers',
		listenedAt: new Date(now - 10 * 60_000),
		skipFederation: true,
		skipStream: true
	});
	await recordScrobble(aliceActorId, {
		artistName: 'VaultOnly Artist',
		trackName: 'VaultOnly Song',
		albumName: 'VaultOnly Album',
		visibility: 'followers',
		listenedAt: new Date(now - 5 * 60_000),
		skipFederation: true,
		skipStream: true
	});

	// Special LIKE characters for search & /listens tests
	await recordScrobble(bobActorId, {
		artistName: '100% Real',
		trackName: 'Under_Score Track',
		albumName: 'Back\\Slash LP',
		visibility: 'public',
		listenedAt: new Date(now - 4 * dayMs),
		skipFederation: true,
		skipStream: true
	});

	// Public & followers-only track loves
	await recordLbFeedback({
		actorId: aliceActorId,
		recordingMbid: null,
		recordingMsid: null,
		score: 1,
		trackMetadata: {
			artist_name: 'Björk Wave1',
			track_name: 'Jóga Wave1',
			release_name: 'Homogenic Wave1'
		}
	});
	await recordLbFeedback({
		actorId: bobActorId,
		recordingMbid: null,
		recordingMsid: null,
		score: 1,
		trackMetadata: {
			artist_name: 'VaultOnly Artist',
			track_name: 'VaultOnly Song',
			release_name: 'VaultOnly Album'
		}
	});
});

describe('Entity URLs, HTML stripping, HTTPS sanitization, and external metadata cache', () => {
	it('builds canonical entity and listen permalink URLs safely', () => {
		expect(artistHref('Björk')).toBe('/artist/Bj%C3%B6rk');
		expect(albumHref('Boards of Canada', 'Geogaddi')).toBe('/album/Boards%20of%20Canada/Geogaddi');
		expect(trackHref('Björk', 'Jóga')).toBe('/track/Bj%C3%B6rk/J%C3%B3ga');
		expect(
			listenPermalinkHref({ id: 'abc-123', username: 'entalice', useShortPrefix: false })
		).toBe('/users/entalice/listens/abc-123');
		expect(
			listenPermalinkHref({
				id: 'abc-123',
				actorUri: 'at://did:plc:xyz',
				atprotoUri: 'at://did:plc:xyz/fm.teal.feed.play/rkey99',
				isLocal: false
			})
		).toBe('/listen/did%3Aplc%3Axyz/rkey99');
	});

	it('strips HTML tags from wiki summaries and rejects non-HTTPS or private URLs', () => {
		expect(stripHtmlTags('<b>Björk</b> <script>alert(1)</script> is a <i>singer</i>.')).toBe(
			'Björk alert(1) is a singer.'
		);
		expect(stripHtmlTags('a'.repeat(1500), 1200)).toHaveLength(1200);
		expect(sanitizeHttpsUrl('http://example.com/img.png')).toBeNull();
		expect(sanitizeHttpsUrl('https://127.0.0.1/secret.png')).toBeNull();
		expect(sanitizeHttpsUrl('https://localhost/foo')).toBeNull();
		expect(sanitizeHttpsUrl('https://en.wikipedia.org/wiki/Bj%C3%B6rk')).toBe(
			'https://en.wikipedia.org/wiki/Bj%C3%B6rk'
		);
	});

	it('gates external metadata fetches when FEDISCROBBLE_DISABLE_ARTWORK_FETCH=1 and caches hits with HTML stripped', async () => {
		const prevDisable = process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH;
		process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = '1';
		const fetchSpy = vi.spyOn(globalThis, 'fetch');

		const disabledRes = await resolveCachedEntityMetadata({
			entityType: 'artist',
			normalizedKey: 'disabled-test-artist',
			displayName: 'Disabled Artist'
		});
		expect(disabledRes).toBeNull();
		expect(fetchSpy).not.toHaveBeenCalled();

		// Now enable fetch with mocked MusicBrainz + Wikimedia REST responses
		process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = '0';
		setMusicBrainzRateLimitMsForTest(0);
		fetchSpy.mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('musicbrainz.org/ws/2/artist/?query=')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							artists: [{ id: 'mbid-bjork-1', name: 'Björk', score: 100 }]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (url.includes('musicbrainz.org/ws/2/artist/mbid-bjork-1')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							tags: [
								{ name: 'electronic', count: 10 },
								{ name: 'art pop', count: 7 }
							],
							relations: [
								{
									type: 'wikipedia',
									url: { resource: 'https://en.wikipedia.org/wiki/Bj%C3%B6rk' }
								},
								{ type: 'bandcamp', url: { resource: 'http://insecure.example.com' } }
							]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (url.includes('en.wikipedia.org/api/rest_v1/page/summary/')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							type: 'standard',
							extract: '<p>Björk Guðmundsdóttir</p> <script>xss()</script> Icelandic musician.',
							content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Bj%C3%B6rk' } },
							thumbnail: { source: 'https://upload.wikimedia.org/bjork.jpg' }
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			return Promise.resolve(new Response('{}', { status: 404 }));
		});

		try {
			const resolved = await resolveCachedEntityMetadata({
				entityType: 'artist',
				normalizedKey: 'bjork-cache-test',
				displayName: 'Björk'
			});
			expect(resolved?.mbid).toBe('mbid-bjork-1');
			expect(resolved?.summary).toBe('Björk Guðmundsdóttir xss() Icelandic musician.');
			expect(resolved?.summary).not.toContain('<script>');
			expect(resolved?.imageUrl).toBe('https://upload.wikimedia.org/bjork.jpg');
			expect(resolved?.externalUrls.bandcamp).toBeUndefined(); // http:// rejected
			expect(resolved?.mbTags).toEqual(['electronic', 'art pop']);

			// Second call hits SQLite cache without calling fetch again
			fetchSpy.mockClear();
			const cached = await resolveCachedEntityMetadata({
				entityType: 'artist',
				normalizedKey: 'bjork-cache-test',
				displayName: 'Björk'
			});
			expect(cached?.mbid).toBe('mbid-bjork-1');
			expect(fetchSpy).not.toHaveBeenCalled();

			const [row] = await db
				.select()
				.from(entityMetadata)
				.where(
					and(
						eq(entityMetadata.entityType, 'artist'),
						eq(entityMetadata.normalizedKey, 'bjork-cache-test')
					)
				)
				.limit(1);
			expect(row).toBeDefined();
			expect(row.expiresAt.getTime() - row.fetchedAt.getTime()).toBeGreaterThan(
				13 * 24 * 60 * 60 * 1000
			);
		} finally {
			process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = prevDisable ?? '1';
			fetchSpy.mockRestore();
		}
	});
});

describe('Entity queries & API routes (artist, album, track)', () => {
	it('resolves Unicode & case-insensitive entity info and enforces followers-only isolation', async () => {
		const artist = await getArtistEntityInfo('bjork wave1');
		expect(artist).not.toBeNull();
		expect(artist!.artist).toBe('Björk Wave1');
		expect(artist!.stats.total_plays).toBe(2); // Excludes Alice's followers-only Bjork play
		expect(artist!.stats.total_listeners).toBe(2);
		expect(artist!.top_tracks.map((t) => t.track)).not.toContain('Private Bjork Track');
		expect(artist!.top_albums.map((a) => a.album)).toEqual(['Homogenic Wave1']);

		const album = await getAlbumEntityInfo('bjork wave1', 'homogenic wave1');
		expect(album).not.toBeNull();
		expect(album!.album).toBe('Homogenic Wave1');
		expect(album!.stats.total_plays).toBe(2);
		expect(album!.top_tracks.map((t) => t.track)).not.toContain('Private Bjork Track');

		const track = await getTrackEntityInfo('bjork wave1', 'joga wave1', {
			viewerActorId: aliceActorId
		});
		expect(track).not.toBeNull();
		expect(track!.track).toBe('Jóga Wave1');
		expect(track!.stats.love_count).toBe(1);
		expect(track!.stats.viewer_loved).toBe(true);
		expect(track!.stats.viewer_plays).toBe(1);

		// Entity with ONLY followers-only plays MUST return null / 404 (even though releases row exists)
		expect(await getArtistEntityInfo('VaultOnly Artist')).toBeNull();
		expect(await getAlbumEntityInfo('VaultOnly Artist', 'VaultOnly Album')).toBeNull();
		expect(await getTrackEntityInfo('VaultOnly Artist', 'VaultOnly Song')).toBeNull();
	});

	it('serves CORS + cache headers on entity API endpoints and supports mobile Bearer auth', async () => {
		const preflight = await optionsArtistApi({} as Parameters<typeof optionsArtistApi>[0]);
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get('access-control-allow-origin')).toBe('*');

		const anonArtistRes = await getArtistApi({
			params: { artist: 'Björk Wave1' },
			url: new URL('https://fediscrobble.app/api/v1/entities/artist/Bj%C3%B6rk%20Wave1'),
			request: new Request('https://fediscrobble.app/api/v1/entities/artist/Bj%C3%B6rk%20Wave1'),
			locals: anonLocals
		} as Parameters<typeof getArtistApi>[0]);
		expect(anonArtistRes.status).toBe(200);
		expect(anonArtistRes.headers.get('cache-control')).toBe('public, max-age=60');
		const anonBody = (await anonArtistRes.json()) as { stats: { viewer_plays: number | null } };
		expect(anonBody.stats.viewer_plays).toBeNull();

		const authArtistRes = await getArtistApi({
			params: { artist: 'Björk Wave1' },
			url: new URL('https://fediscrobble.app/api/v1/entities/artist/Bj%C3%B6rk%20Wave1'),
			request: new Request('https://fediscrobble.app/api/v1/entities/artist/Bj%C3%B6rk%20Wave1', {
				headers: { Authorization: `Bearer ${aliceMobileToken}` }
			}),
			locals: anonLocals
		} as Parameters<typeof getArtistApi>[0]);
		expect(authArtistRes.status).toBe(200);
		expect(authArtistRes.headers.get('cache-control')).toBe('private, no-store');
		expect(authArtistRes.headers.get('vary')).toBe('Authorization, Cookie');
		const authBody = (await authArtistRes.json()) as { stats: { viewer_plays: number | null } };
		// Alice has 1 public + 1 followers play of Bjork Wave1
		expect(authBody.stats.viewer_plays).toBe(2);

		const vaultAlbumRes = await getAlbumApi({
			params: { artist: 'VaultOnly Artist', album: 'VaultOnly Album' },
			url: new URL(
				'https://fediscrobble.app/api/v1/entities/album/VaultOnly%20Artist/VaultOnly%20Album'
			),
			request: new Request(
				'https://fediscrobble.app/api/v1/entities/album/VaultOnly%20Artist/VaultOnly%20Album'
			),
			locals: anonLocals
		} as Parameters<typeof getAlbumApi>[0]);
		expect(vaultAlbumRes.status).toBe(404);

		const trackRes = await getTrackApi({
			params: { artist: 'Boards of Canada Wave1', track: 'Roygbiv Wave1' },
			url: new URL(
				'https://fediscrobble.app/api/v1/entities/track/Boards%20of%20Canada%20Wave1/Roygbiv%20Wave1'
			),
			request: new Request(
				'https://fediscrobble.app/api/v1/entities/track/Boards%20of%20Canada%20Wave1/Roygbiv%20Wave1'
			),
			locals: anonLocals
		} as Parameters<typeof getTrackApi>[0]);
		expect(trackRes.status).toBe(200);
	});
});

describe('Global /listens, /leaderboard, /search, and calendar months', () => {
	it('paginates public global /listens strictly excluding unlisted & followers-only plays', async () => {
		const page1 = await getGlobalListensPage({ limit: 2 });
		expect(page1.items.length).toBe(2);
		expect(page1.pagination.has_older).toBe(true);
		expect(page1.pagination.older_cursor).toBeTruthy();

		const allPublic = await getGlobalListensPage({ limit: 50 });
		const tracks = allPublic.items.map((i) => i.track);
		expect(tracks).toContain('Jóga Wave1');
		expect(tracks).not.toContain('Aquarius Wave1'); // unlisted
		expect(tracks).not.toContain('VaultOnly Song'); // followers
		expect(tracks).not.toContain('Private Bjork Track'); // followers

		const filteredByActor = await getGlobalListensPage({ actor: 'entbob' });
		expect(filteredByActor.items.every((i) => i.actor.username === 'entbob')).toBe(true);

		const filteredByLike = await getGlobalListensPage({ q: '100% Real' });
		expect(filteredByLike.items.map((i) => i.track)).toEqual(['Under_Score Track']);

		const apiRes = await getListensApi({
			url: new URL('https://fediscrobble.app/api/v1/listens?limit=2')
		} as Parameters<typeof getListensApi>[0]);
		expect(apiRes.status).toBe(200);
		expect(apiRes.headers.get('access-control-allow-origin')).toBe('*');
	});

	it('scopes leaderboard periods (today, week, month, all_time) and excludes unlisted & followers', async () => {
		const today = await getGlobalLeaderboard({ period: 'today', limit: 25 });
		expect(today.period).toBe('today');
		expect(today.top_artists.map((a) => a.artist)).toContain('Björk Wave1');
		expect(today.top_artists.map((a) => a.artist)).not.toContain('Boards of Canada Wave1');
		expect(today.top_artists.map((a) => a.artist)).not.toContain('VaultOnly Artist');

		const week = await getGlobalLeaderboard({ period: 'week', limit: 25 });
		expect(week.top_artists.map((a) => a.artist)).toContain('100% Real');
		expect(week.top_artists.map((a) => a.artist)).not.toContain('Boards of Canada Wave1'); // 15d ago

		const month = await getGlobalLeaderboard({ period: 'month', limit: 25 });
		expect(month.top_artists.map((a) => a.artist)).toContain('Boards of Canada Wave1');
		// Unlisted Aquarius Wave1 must NOT inflate public leaderboard count (only 1 public BoC play)
		const bocEntry = month.top_artists.find((a) => a.artist === 'Boards of Canada Wave1');
		expect(bocEntry?.plays).toBe(1);
		expect(month.top_artists.map((a) => a.artist)).not.toContain('Old Archive Band');

		const allTime = await getGlobalLeaderboard({ period: 'all_time', limit: 25 });
		expect(allTime.from_ts).toBeNull();
		expect(allTime.summary.total_listens).toBeGreaterThanOrEqual(month.summary.total_listens + 6);
		expect(
			(await getArtistEntityInfo('Old Archive Band', { period: '30d' }))?.stats.total_plays
		).toBe(0);
		expect(
			(await getArtistEntityInfo('Old Archive Band', { period: 'all' }))?.stats.total_plays
		).toBe(6);

		const apiRes = await getLeaderboardApi({
			url: new URL('https://fediscrobble.app/api/v1/leaderboard?period=month&limit=5')
		} as Parameters<typeof getLeaderboardApi>[0]);
		expect(apiRes.status).toBe(200);
		const apiBody = (await apiRes.json()) as { period: string };
		expect(apiBody.period).toBe('month');

		const discoveryToday = await getGlobalDiscovery('today');
		expect(discoveryToday.period).toBe('today');
	});

	it('searches actors/entities globally and scopes scope=me strictly to authenticated caller', async () => {
		const globalActors = await searchAll({ query: 'entalice', type: 'actors', scope: 'global' });
		expect(globalActors.actors.map((a) => a.username)).toContain('entalice');

		// Internal @__instance__ actor must never appear in search results
		const instanceSearch = await searchAll({
			query: INSTANCE_ACTOR_IDENTIFIER,
			type: 'actors',
			scope: 'global'
		});
		expect(
			instanceSearch.actors.some((a) => a.handle.includes(`@${INSTANCE_ACTOR_IDENTIFIER}@`))
		).toBe(false);

		// Global search must NEVER return followers-only entities
		const globalSecret = await searchAll({ query: 'VaultOnly', scope: 'global' });
		expect(globalSecret.artists).toEqual([]);
		expect(globalSecret.albums).toEqual([]);
		expect(globalSecret.tracks).toEqual([]);

		// Personal library search (scope=me) returns caller's followers-only plays and excludes others'
		const aliceMe = await searchAll({
			query: 'VaultOnly',
			scope: 'me',
			viewerActorId: aliceActorId
		});
		expect(aliceMe.artists.map((a) => a.artist)).toEqual(['VaultOnly Artist']);

		const bobMe = await searchAll({
			query: 'VaultOnly',
			scope: 'me',
			viewerActorId: bobActorId
		});
		expect(bobMe.artists).toEqual([]);

		// HTTP API validation & auth checks
		const emptyQ = await getSearchApi({
			url: new URL('https://fediscrobble.app/api/v1/search?q='),
			request: new Request('https://fediscrobble.app/api/v1/search?q='),
			locals: anonLocals
		} as Parameters<typeof getSearchApi>[0]);
		expect(emptyQ.status).toBe(400);

		const unauthMe = await getSearchApi({
			url: new URL('https://fediscrobble.app/api/v1/search?q=VaultOnly&scope=me'),
			request: new Request('https://fediscrobble.app/api/v1/search?q=VaultOnly&scope=me'),
			locals: anonLocals
		} as Parameters<typeof getSearchApi>[0]);
		expect(unauthMe.status).toBe(401);

		const authMe = await getSearchApi({
			url: new URL('https://fediscrobble.app/api/v1/search?q=VaultOnly&scope=me'),
			request: new Request('https://fediscrobble.app/api/v1/search?q=VaultOnly&scope=me'),
			locals: aliceLocals
		} as Parameters<typeof getSearchApi>[0]);
		expect(authMe.status).toBe(200);
		expect(authMe.headers.get('cache-control')).toBe('private, no-store');

		const okBob = await getSearchApi({
			url: new URL('https://fediscrobble.app/api/v1/search?q=Homogenic'),
			request: new Request('https://fediscrobble.app/api/v1/search?q=Homogenic'),
			locals: bobLocals
		} as Parameters<typeof getSearchApi>[0]);
		expect(okBob.status).toBe(200);
	});

	it('aggregates actor calendar months with visibility gating and advertises Wave 1 in well-known', async () => {
		const monthsPublic = await getActorCalendarMonths(aliceActorId, false);
		expect(monthsPublic.length).toBeGreaterThanOrEqual(2);
		const totalPublic = monthsPublic.reduce((sum, m) => sum + m.count, 0);

		const monthsAll = await getActorCalendarMonths(aliceActorId, true);
		const totalAll = monthsAll.reduce((sum, m) => sum + m.count, 0);
		expect(totalAll).toBe(totalPublic + 2); // 2 followers-only plays for Alice

		const wkRes = await getWellKnown({
			url: new URL('https://fediscrobble.app/.well-known/fediscrobble')
		} as Parameters<typeof getWellKnown>[0]);
		const wk = (await wkRes.json()) as Record<string, unknown>;
		expect(wk.listens).toBe('https://fediscrobble.app/api/v1/listens');
		expect(wk.leaderboard).toContain('/api/v1/leaderboard');
		expect(wk.search).toContain('/api/v1/search');
		expect(wk.entities).toBeDefined();
	});

	it('enforces WCAG 2.2 combobox/listbox attributes in SearchTypeahead.svelte', () => {
		const here = dirname(fileURLToPath(import.meta.url));
		const source = readFileSync(resolve(here, '../components/SearchTypeahead.svelte'), 'utf8');
		expect(source).toContain('role="combobox"');
		expect(source).toContain('aria-expanded=');
		expect(source).toContain('aria-controls=');
		expect(source).toContain('aria-activedescendant=');
		expect(source).toContain('role="listbox"');
		expect(source).toContain('role="option"');
	});
});

describe('Non-blocking background entity metadata refresh & transient error handling', () => {
	it('returns immediately on cold misses, deduplicates 4 concurrent requests into 1 background refresh, and serves cached metadata next', async () => {
		const artistName = 'Async Refresh Artist 4x';
		await recordScrobble(aliceActorId, {
			artistName,
			trackName: 'Async Refresh Track',
			albumName: 'Async Refresh Album',
			visibility: 'public',
			listenedAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
			skipFederation: true,
			skipStream: true
		});

		const prevDisable = process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH;
		process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = '0';
		setMusicBrainzRateLimitMsForTest(0);

		let searchCalls = 0;
		let detailCalls = 0;
		let wikiCalls = 0;
		let releaseFetch!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseFetch = resolve;
		});

		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('musicbrainz.org/ws/2/artist/?query=')) {
				searchCalls += 1;
				await gate;
				return new Response(
					JSON.stringify({
						artists: [{ id: 'mbid-async-4x', name: artistName, score: 100 }]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url.includes('musicbrainz.org/ws/2/artist/mbid-async-4x')) {
				detailCalls += 1;
				return new Response(
					JSON.stringify({
						tags: [{ name: 'ambient', count: 9 }],
						relations: [
							{
								type: 'wikipedia',
								url: { resource: 'https://en.wikipedia.org/wiki/Async_Refresh_Artist' }
							}
						]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			if (url.includes('en.wikipedia.org/api/rest_v1/page/summary/')) {
				wikiCalls += 1;
				return new Response(
					JSON.stringify({
						type: 'standard',
						extract: 'Background refreshed artist bio.',
						content_urls: {
							desktop: { page: 'https://en.wikipedia.org/wiki/Async_Refresh_Artist' }
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			return new Response('{}', { status: 404 });
		});

		try {
			const start = performance.now();
			const results = await Promise.all([
				getArtistEntityInfo(artistName),
				getArtistEntityInfo(artistName),
				getArtistEntityInfo(artistName),
				getArtistEntityInfo(artistName)
			]);
			const elapsedMs = performance.now() - start;

			expect(elapsedMs).toBeLessThan(150);
			for (const res of results) {
				expect(res).not.toBeNull();
				expect(res!.artist).toBe(artistName);
				expect(res!.bio).toBeNull();
			}

			// Allow background refresh to finish
			releaseFetch();
			await waitForPendingEntityMetadataRefreshesForTest();

			expect(searchCalls).toBe(1);
			expect(detailCalls).toBe(1);
			expect(wikiCalls).toBe(1);

			// Subsequent call serves cached metadata without triggering fetch
			fetchSpy.mockClear();
			const warm = await getArtistEntityInfo(artistName);
			expect(warm?.mbids.artist_mbid).toBe('mbid-async-4x');
			expect(warm?.bio?.summary).toBe('Background refreshed artist bio.');
			expect(warm?.tags.map((t) => t.tag)).toContain('ambient');
			expect(fetchSpy).not.toHaveBeenCalled();
		} finally {
			releaseFetch();
			await waitForPendingEntityMetadataRefreshesForTest();
			process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = prevDisable ?? '1';
			fetchSpy.mockRestore();
		}
	});

	it('serves stale metadata immediately, preserves stale rows on transient errors, and only caches confirmed misses', async () => {
		const staleArtist = 'Stale Preserved Artist';
		const staleKey = normalizeKeyPart(staleArtist);
		await recordScrobble(aliceActorId, {
			artistName: staleArtist,
			trackName: 'Stale Song',
			albumName: 'Stale Album',
			visibility: 'public',
			listenedAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
			skipFederation: true,
			skipStream: true
		});

		const pastFetched = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
		const pastExpired = new Date(Date.now() - 24 * 60 * 60 * 1000);
		await db
			.insert(entityMetadata)
			.values({
				entityType: 'artist',
				normalizedKey: staleKey,
				displayName: staleArtist,
				secondaryName: '',
				mbid: 'mbid-stale-1',
				summary: 'Existing stale summary',
				summarySource: 'wikipedia',
				summaryUrl: 'https://en.wikipedia.org/wiki/Stale_Preserved_Artist',
				imageUrl: null,
				externalUrlsJson: '{}',
				mbTagsJson: JSON.stringify(['shoegaze']),
				fetchedAt: pastFetched,
				expiresAt: pastExpired
			})
			.onConflictDoUpdate({
				target: [entityMetadata.entityType, entityMetadata.normalizedKey],
				set: {
					summary: 'Existing stale summary',
					fetchedAt: pastFetched,
					expiresAt: pastExpired
				}
			});

		const prevDisable = process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH;
		process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = '0';
		setMusicBrainzRateLimitMsForTest(0);

		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('musicbrainz.org/ws/2/artist/mbid-stale-1')) {
				return Promise.resolve(new Response('Service Unavailable', { status: 503 }));
			}
			if (url.includes('transient-429-artist')) {
				return Promise.resolve(new Response('Too Many Requests', { status: 429 }));
			}
			if (url.includes('transient-net-artist')) {
				return Promise.reject(new TypeError('fetch failed'));
			}
			if (url.includes('confirmed-miss-artist')) {
				return Promise.resolve(
					new Response(JSON.stringify({ artists: [] }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			return Promise.resolve(new Response('{}', { status: 404 }));
		});

		try {
			// Stale row is returned immediately; background 503 leaves stale row intact
			const staleInfo = await getArtistEntityInfo(staleArtist);
			expect(staleInfo?.bio?.summary).toBe('Existing stale summary');
			await waitForPendingEntityMetadataRefreshesForTest();

			const [preservedRow] = await db
				.select()
				.from(entityMetadata)
				.where(
					and(eq(entityMetadata.entityType, 'artist'), eq(entityMetadata.normalizedKey, staleKey))
				)
				.limit(1);
			expect(preservedRow?.summary).toBe('Existing stale summary');
			expect(preservedRow?.expiresAt.getTime()).toBe(pastExpired.getTime());

			// Cold miss with HTTP 429 must not write negative cache entry
			const rateLimited = await resolveCachedEntityMetadata({
				entityType: 'artist',
				normalizedKey: 'transient-429-key',
				displayName: 'transient-429-artist'
			});
			expect(rateLimited).toBeNull();
			const [row429] = await db
				.select()
				.from(entityMetadata)
				.where(
					and(
						eq(entityMetadata.entityType, 'artist'),
						eq(entityMetadata.normalizedKey, 'transient-429-key')
					)
				)
				.limit(1);
			expect(row429).toBeUndefined();

			// Cold miss with network error must not write negative cache entry
			const netErr = await resolveCachedEntityMetadata({
				entityType: 'artist',
				normalizedKey: 'transient-net-key',
				displayName: 'transient-net-artist'
			});
			expect(netErr).toBeNull();
			const [rowNet] = await db
				.select()
				.from(entityMetadata)
				.where(
					and(
						eq(entityMetadata.entityType, 'artist'),
						eq(entityMetadata.normalizedKey, 'transient-net-key')
					)
				)
				.limit(1);
			expect(rowNet).toBeUndefined();

			// Confirmed miss (empty MusicBrainz result) persists 3-day negative cache entry
			const confirmedMiss = await resolveCachedEntityMetadata({
				entityType: 'artist',
				normalizedKey: 'confirmed-miss-key',
				displayName: 'confirmed-miss-artist'
			});
			expect(confirmedMiss?.summary).toBeNull();
			const [rowMiss] = await db
				.select()
				.from(entityMetadata)
				.where(
					and(
						eq(entityMetadata.entityType, 'artist'),
						eq(entityMetadata.normalizedKey, 'confirmed-miss-key')
					)
				)
				.limit(1);
			expect(rowMiss).toBeDefined();
			const ttlMs = rowMiss.expiresAt.getTime() - rowMiss.fetchedAt.getTime();
			expect(ttlMs).toBeGreaterThanOrEqual(2 * 24 * 60 * 60 * 1000);
			expect(ttlMs).toBeLessThanOrEqual(4 * 24 * 60 * 60 * 1000);
		} finally {
			await waitForPendingEntityMetadataRefreshesForTest();
			process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = prevDisable ?? '1';
			fetchSpy.mockRestore();
		}
	});

	it('completes track toggleLove action immediately without blocking on upstream metadata fetches', async () => {
		const artistName = 'Love Fast Artist';
		const trackName = 'Love Fast Track';
		await recordScrobble(aliceActorId, {
			artistName,
			trackName,
			albumName: 'Love Fast Album',
			recordingMbid: '11111111-1111-4111-8111-111111111111',
			visibility: 'public',
			listenedAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
			skipFederation: true,
			skipStream: true
		});

		const prevDisable = process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH;
		process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = '0';
		setMusicBrainzRateLimitMsForTest(0);

		let releaseFetch!: () => void;
		const fetchGate = new Promise<void>((resolve) => {
			releaseFetch = resolve;
		});

		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			await fetchGate;
			return new Response(JSON.stringify({ relations: [], tags: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		});

		try {
			const formData = new FormData();
			formData.set('score', '1');
			const start = performance.now();
			const res = await trackPageActions.toggleLove({
				params: { artist: artistName, track: trackName },
				request: new Request(
					'https://fediscrobble.app/track/Love%20Fast%20Artist/Love%20Fast%20Track',
					{
						method: 'POST',
						body: formData
					}
				),
				locals: aliceLocals
			} as Parameters<typeof trackPageActions.toggleLove>[0]);
			const elapsedMs = performance.now() - start;

			expect(elapsedMs).toBeLessThan(150);
			expect(res).toEqual({ ok: true, loved: true });
		} finally {
			releaseFetch();
			await waitForPendingEntityMetadataRefreshesForTest();
			process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = prevDisable ?? '1';
			fetchSpy.mockRestore();
		}
	});

	it('builds tag, entity view, and viewer library drill-down URLs with clean fallbacks', () => {
		expect(tagHref('art pop')).toBe('/tag/art-pop');
		expect(tagHref('R&B')).toBe('/tag/r%26b');
		expect(buildEntityViewHref('/artist/Bj%C3%B6rk', '30d', 'mine')).toBe(
			'/artist/Bj%C3%B6rk?period=30d&scope=mine'
		);
		expect(buildEntityViewHref('/artist/Bj%C3%B6rk', '30d', 'global')).toBe(
			'/artist/Bj%C3%B6rk?period=30d'
		);
		expect(
			buildEntityViewHref('/artist/Bj%C3%B6rk', '30d', 'global', { explicitGlobal: true })
		).toBe('/artist/Bj%C3%B6rk?period=30d&scope=global');

		expect(
			viewerLibraryEntityHref({
				username: 'entalice',
				entityType: 'artist',
				artist: 'Boards of Canada'
			})
		).toBe('/users/entalice?artist=Boards%20of%20Canada');
		expect(
			viewerLibraryEntityHref({
				username: 'entalice',
				entityType: 'album',
				artist: 'Boards of Canada',
				releaseId: 'rel-123'
			})
		).toBe('/users/entalice?release=rel-123');
		expect(
			viewerLibraryEntityHref({
				username: 'entalice',
				entityType: 'album',
				artist: 'Boards of Canada',
				releaseId: null
			})
		).toBe('/users/entalice?artist=Boards%20of%20Canada');
		expect(
			viewerLibraryEntityHref({
				username: 'entalice',
				entityType: 'track',
				artist: 'Boards of Canada',
				normalizedTrackKey: 'boards of canada::roygbiv'
			})
		).toBe('/users/entalice?track=boards%20of%20canada%3A%3Aroygbiv');
		expect(
			viewerLibraryEntityHref({
				username: 'entalice',
				entityType: 'track',
				artist: 'Boards of Canada',
				normalizedTrackKey: null
			})
		).toBe('/users/entalice?artist=Boards%20of%20Canada');
		expect(
			viewerLibraryEntityHref({
				username: null,
				entityType: 'artist',
				artist: 'Boards of Canada'
			})
		).toBeNull();
	});

	it('scopes artist, album, and track queries to viewerActorId when scope=mine, includes owner followers-only plays, excludes other listeners, and falls back safely when signed out', async () => {
		expect(parseEntityScope('mine', aliceActorId)).toBe('mine');
		expect(parseEntityScope('mine', null)).toBe('global');
		expect(parseEntityScope('global', aliceActorId)).toBe('global');
		expect(parseEntityScope('invalid', aliceActorId)).toBe('global');

		// Artist page with scope=mine for Alice on Björk Wave1:
		// Alice has 1 public (Jóga Wave1) + 1 followers (Private Bjork Track); Bob has 1 public (Bachelorette Wave1)
		const aliceArtist = await getArtistEntityInfo('Björk Wave1', {
			period: 'all',
			scope: 'mine',
			viewerActorId: aliceActorId
		});
		expect(aliceArtist).not.toBeNull();
		expect(aliceArtist!.scope).toBe('mine');
		// Global hero totals are preserved
		expect(aliceArtist!.stats.total_plays).toBe(2);
		expect(aliceArtist!.stats.total_listeners).toBe(2);
		expect(aliceArtist!.stats.viewer_plays).toBe(2);
		expect(aliceArtist!.viewer_summary?.total_plays).toBe(2);
		expect(aliceArtist!.viewer_summary?.first_played).toBeTruthy();
		expect(aliceArtist!.viewer_summary?.last_played).toBeTruthy();
		// Personal top tracks include Alice's followers-only track and exclude Bob's track
		expect(aliceArtist!.top_tracks.map((t) => t.track).sort()).toEqual([
			'Jóga Wave1',
			'Private Bjork Track'
		]);
		expect(aliceArtist!.top_albums.map((a) => a.album)).toEqual(['Homogenic Wave1']);
		expect(aliceArtist!.top_albums[0]?.plays).toBe(2);
		expect(aliceArtist!.recent_plays.every((p) => p.actor.username === 'entalice')).toBe(true);
		expect(aliceArtist!.top_listeners).toEqual([]);

		// Bob viewing Björk Wave1 with scope=mine sees ONLY Bob's play and NEVER Alice's followers-only play
		const bobArtist = await getArtistEntityInfo('Björk Wave1', {
			period: 'all',
			scope: 'mine',
			viewerActorId: bobActorId
		});
		expect(bobArtist).not.toBeNull();
		expect(bobArtist!.top_tracks.map((t) => t.track)).toEqual(['Bachelorette Wave1']);
		expect(bobArtist!.recent_plays.every((p) => p.actor.username === 'entbob')).toBe(true);

		// Album page with scope=mine for Alice on Homogenic Wave1
		const aliceAlbum = await getAlbumEntityInfo('Björk Wave1', 'Homogenic Wave1', {
			period: 'all',
			scope: 'mine',
			viewerActorId: aliceActorId
		});
		expect(aliceAlbum).not.toBeNull();
		expect(aliceAlbum!.scope).toBe('mine');
		expect(aliceAlbum!.stats.total_plays).toBe(2);
		expect(aliceAlbum!.top_tracks.map((t) => t.track).sort()).toEqual([
			'Jóga Wave1',
			'Private Bjork Track'
		]);
		expect(aliceAlbum!.recent_plays.every((p) => p.actor.username === 'entalice')).toBe(true);
		expect(aliceAlbum!.top_listeners).toEqual([]);

		// Track page with scope=mine for Alice on Jóga Wave1 (returns normalized_track_key)
		const aliceTrack = await getTrackEntityInfo('Björk Wave1', 'Jóga Wave1', {
			period: 'all',
			scope: 'mine',
			viewerActorId: aliceActorId
		});
		expect(aliceTrack).not.toBeNull();
		expect(aliceTrack!.scope).toBe('mine');
		expect(aliceTrack!.normalized_track_key).toBeTruthy();
		expect(aliceTrack!.recent_plays).toHaveLength(1);
		expect(aliceTrack!.recent_plays[0]?.actor.username).toBe('entalice');
		expect(aliceTrack!.top_listeners).toEqual([]);

		// Signed-out request with ?scope=mine on route loaders falls back safely to global
		const anonArtistLoad = (await loadArtistPage({
			params: { artist: 'Björk Wave1' },
			url: new URL('https://fediscrobble.app/artist/Bj%C3%B6rk%20Wave1?scope=mine&period=30d'),
			locals: anonLocals
		} as Parameters<typeof loadArtistPage>[0])) as {
			scope: string;
			entity: { top_tracks: Array<{ track: string }> };
		};
		expect(anonArtistLoad.scope).toBe('global');
		expect(anonArtistLoad.entity.top_tracks.map((t) => t.track)).not.toContain(
			'Private Bjork Track'
		);

		const signedInAlbumLoad = (await loadAlbumPage({
			params: { artist: 'Björk Wave1', album: 'Homogenic Wave1' },
			url: new URL(
				'https://fediscrobble.app/album/Bj%C3%B6rk%20Wave1/Homogenic%20Wave1?scope=mine&period=30d'
			),
			locals: aliceLocals
		} as Parameters<typeof loadAlbumPage>[0])) as {
			scope: string;
			entity: { top_tracks: Array<{ track: string }> };
		};
		expect(signedInAlbumLoad.scope).toBe('mine');
		expect(signedInAlbumLoad.entity.top_tracks.map((t) => t.track)).toContain(
			'Private Bjork Track'
		);

		const anonTrackLoad = (await loadTrackPage({
			params: { artist: 'Björk Wave1', track: 'Jóga Wave1' },
			url: new URL(
				'https://fediscrobble.app/track/Bj%C3%B6rk%20Wave1/J%C3%B3ga%20Wave1?scope=mine'
			),
			locals: anonLocals
		} as Parameters<typeof loadTrackPage>[0])) as { scope: string };
		expect(anonTrackLoad.scope).toBe('global');
	});
});
