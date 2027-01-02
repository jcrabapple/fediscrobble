import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from './db';
import { decryptSecret, decryptStrictSecret, encryptSecret } from './crypto';
import { actors, localAccounts, mirrors, nowPlaying, scrobbles } from './db/schema';
import { recordScrobble } from './scrobble';
import {
	assertEncryptionConfiguredForCredentials,
	createSpotifyAuthFlow,
	decryptStreamingCredentials,
	encryptStreamingCredentials,
	getStreamingMirrorBackoff,
	listenBrainzConnector,
	parseSpotifyOAuthCookie,
	resetStreamingPollerState,
	runStreamingPollPass,
	SPOTIFY_OAUTH_COOKIE_NAME,
	spotifyConnector,
	StreamingAuthError,
	StreamingRateLimitError,
	syncActorStreamingMirror
} from './streaming';
import {
	DELETE as deleteStreamingRoute,
	GET as getStreamingRoute,
	POST as saveStreamingRoute
} from '../../routes/api/mirrors/streaming/+server';
import { POST as syncStreamingRoute } from '../../routes/api/mirrors/streaming/sync/+server';
import { GET as spotifyAuthRoute } from '../../routes/api/mirrors/spotify/auth/+server';
import { GET as spotifyCallbackRoute } from '../../routes/api/mirrors/spotify/callback/+server';

let actorAId: string;
let actorBId: string;

const origEnv = {
	NODE_ENV: process.env.NODE_ENV,
	ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
	SPOTIFY_CLIENT_ID: process.env.SPOTIFY_CLIENT_ID,
	SPOTIFY_CLIENT_SECRET: process.env.SPOTIFY_CLIENT_SECRET,
	LASTFM_API_KEY: process.env.LASTFM_API_KEY,
	STREAMING_POLL_CONCURRENCY: process.env.STREAMING_POLL_CONCURRENCY
};

function makeAuthLocals(actorId: string, username: string) {
	return {
		user: {
			actor: { id: actorId, handle: `@${username}@fediscrobble.app` },
			account: { actorId, username }
		}
	};
}

beforeAll(async () => {
	const [actorA] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/stream_a',
			handle: '@stream_a@fediscrobble.app',
			displayName: 'Stream User A',
			isLocal: true
		})
		.returning({ id: actors.id });

	const [actorB] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/stream_b',
			handle: '@stream_b@fediscrobble.app',
			displayName: 'Stream User B',
			isLocal: true
		})
		.returning({ id: actors.id });

	actorAId = actorA.id;
	actorBId = actorB.id;

	await db.insert(localAccounts).values([
		{
			actorId: actorAId,
			username: 'stream_a',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@stream_a',
			accessToken: 'tok_stream_a'
		},
		{
			actorId: actorBId,
			username: 'stream_b',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@stream_b',
			accessToken: 'tok_stream_b'
		}
	]);
});

beforeEach(async () => {
	resetStreamingPollerState();
	await db.delete(mirrors).where(eq(mirrors.actorId, actorAId));
	await db.delete(mirrors).where(eq(mirrors.actorId, actorBId));
	await db.delete(scrobbles).where(eq(scrobbles.actorId, actorAId));
	await db.delete(scrobbles).where(eq(scrobbles.actorId, actorBId));
	await db.delete(nowPlaying).where(eq(nowPlaying.actorId, actorAId));
	await db.delete(nowPlaying).where(eq(nowPlaying.actorId, actorBId));
});

afterEach(() => {
	vi.restoreAllMocks();
	process.env.NODE_ENV = origEnv.NODE_ENV;
	if (origEnv.ENCRYPTION_KEY === undefined) delete process.env.ENCRYPTION_KEY;
	else process.env.ENCRYPTION_KEY = origEnv.ENCRYPTION_KEY;
	if (origEnv.SPOTIFY_CLIENT_ID === undefined) delete process.env.SPOTIFY_CLIENT_ID;
	else process.env.SPOTIFY_CLIENT_ID = origEnv.SPOTIFY_CLIENT_ID;
	if (origEnv.SPOTIFY_CLIENT_SECRET === undefined) delete process.env.SPOTIFY_CLIENT_SECRET;
	else process.env.SPOTIFY_CLIENT_SECRET = origEnv.SPOTIFY_CLIENT_SECRET;
	if (origEnv.LASTFM_API_KEY === undefined) delete process.env.LASTFM_API_KEY;
	else process.env.LASTFM_API_KEY = origEnv.LASTFM_API_KEY;
	if (origEnv.STREAMING_POLL_CONCURRENCY === undefined) {
		delete process.env.STREAMING_POLL_CONCURRENCY;
	} else {
		process.env.STREAMING_POLL_CONCURRENCY = origEnv.STREAMING_POLL_CONCURRENCY;
	}
});

describe('Streaming pollers: credentials & security guardrails', () => {
	it('encrypts and decrypts streaming credentials as JSON via AES-256-GCM', () => {
		const enc = encryptStreamingCredentials({
			provider: 'spotify',
			accessToken: 'sp_access_secret',
			refreshToken: 'sp_refresh_secret',
			expiresAt: Date.now() + 3600_000
		});
		expect(enc.startsWith('v1:')).toBe(true);
		expect(enc).not.toContain('sp_refresh_secret');
		expect(enc).not.toContain('sp_access_secret');

		const dec = decryptStreamingCredentials(enc);
		expect(dec).toMatchObject({
			provider: 'spotify',
			accessToken: 'sp_access_secret',
			refreshToken: 'sp_refresh_secret'
		});
	});

	it('requires ENCRYPTION_KEY in production before storing credentials', () => {
		process.env.NODE_ENV = 'production';
		delete process.env.ENCRYPTION_KEY;

		expect(() => assertEncryptionConfiguredForCredentials()).toThrow(/ENCRYPTION_KEY/);
		expect(() =>
			encryptStreamingCredentials({
				provider: 'lastfm',
				username: 'alice',
				apiKey: 'secret-key'
			})
		).toThrow(/ENCRYPTION_KEY/);
	});

	it('returns null on corrupted ciphertext and persists auth error + backoff during sync', async () => {
		const corrupt = 'v1:00112233445566778899aabb:00112233445566778899aabbccddeeff:deadbeef';
		expect(decryptStreamingCredentials(corrupt)).toBeNull();

		const [mirror] = await db
			.insert(mirrors)
			.values({
				actorId: actorAId,
				provider: 'lastfm',
				handle: 'corrupt_user',
				credentialsEnc: corrupt,
				enabled: true,
				syncInbound: true
			})
			.returning();

		await expect(syncActorStreamingMirror(actorAId, 'lastfm', { manual: true })).rejects.toThrow(
			StreamingAuthError
		);

		const [after] = await db.select().from(mirrors).where(eq(mirrors.id, mirror.id));
		expect(after?.lastError).toContain('could not be read');
		expect(getStreamingMirrorBackoff(mirror.id)).not.toBeNull();
	});
});

describe('Streaming pollers: Last.fm connector', () => {
	it('polls recent tracks with from watermark, parses now-playing, deduplicates, and advances watermark only after commit', async () => {
		const initialWatermark = new Date('2026-12-20T10:00:00Z');
		await db.insert(mirrors).values({
			actorId: actorAId,
			provider: 'lastfm',
			handle: 'alice_fm',
			credentialsEnc: encryptStreamingCredentials({
				provider: 'lastfm',
				username: 'alice_fm',
				apiKey: 'lfm_key_123'
			}),
			watermarkAt: initialWatermark,
			enabled: true,
			syncInbound: true
		});

		// Pre-record one scrobble within 120s DEDUP_WINDOW_MS (e.g. from mobile app)
		await recordScrobble(actorAId, {
			trackName: 'Reckoner',
			artistName: 'Radiohead',
			albumName: 'In Rainbows',
			listenedAt: new Date('2026-12-20T10:15:30Z'),
			source: 'audioscrobbler-2.0',
			skipFederation: true,
			skipStream: true
		});

		const fetchedUrls: string[] = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			fetchedUrls.push(url);
			return Promise.resolve(
				new Response(
					JSON.stringify({
						recenttracks: {
							track: [
								{
									name: 'Nude',
									artist: { '#text': 'Radiohead' },
									album: { '#text': 'In Rainbows' },
									'@attr': { nowplaying: 'true' }
								},
								{
									name: 'Weird Fishes/Arpeggi',
									artist: { '#text': 'Radiohead' },
									album: { '#text': 'In Rainbows' },
									date: { uts: String(Math.floor(Date.parse('2026-12-20T10:20:00Z') / 1000)) }
								},
								{
									name: 'Reckoner',
									artist: { '#text': 'Radiohead' },
									album: { '#text': 'In Rainbows' },
									date: { uts: String(Math.floor(Date.parse('2026-12-20T10:15:00Z') / 1000)) }
								}
							],
							'@attr': { totalPages: '1', total: '2', page: '1' }
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);
		});

		const result = await syncActorStreamingMirror(actorAId, 'lastfm');
		expect(result.fetched).toBe(2);
		expect(result.imported).toBe(1);
		expect(result.duplicates).toBe(1);
		expect(result.nowPlayingUpdated).toBe(true);

		// Verify `from` query param was watermark + 1 second
		const expectedFrom = String(Math.floor(initialWatermark.getTime() / 1000) + 1);
		expect(fetchedUrls[0]).toContain(`from=${expectedFrom}`);

		// Verify now_playing table updated
		const [np] = await db.select().from(nowPlaying).where(eq(nowPlaying.actorId, actorAId));
		expect(np?.trackName).toBe('Nude');
		expect(np?.artistName).toBe('Radiohead');

		// Verify watermark advanced to newest committed listen
		const [updatedMirror] = await db
			.select()
			.from(mirrors)
			.where(and(eq(mirrors.actorId, actorAId), eq(mirrors.provider, 'lastfm')));
		expect(updatedMirror?.watermarkAt?.toISOString()).toBe('2026-12-20T10:20:00.000Z');
		expect(updatedMirror?.lastError).toBeNull();
	});

	it('respects LastFmRateLimitError Retry-After without losing watermark or blocking other users', async () => {
		const watermarkA = new Date('2026-12-20T11:00:00Z');
		const [mirrorA] = await db
			.insert(mirrors)
			.values({
				actorId: actorAId,
				provider: 'lastfm',
				handle: 'rate_limited_user',
				credentialsEnc: encryptStreamingCredentials({
					provider: 'lastfm',
					username: 'rate_limited_user',
					apiKey: 'lfm_key_a'
				}),
				watermarkAt: watermarkA,
				enabled: true,
				syncInbound: true
			})
			.returning();

		await db.insert(mirrors).values({
			actorId: actorBId,
			provider: 'lastfm',
			handle: 'healthy_user',
			credentialsEnc: encryptStreamingCredentials({
				provider: 'lastfm',
				username: 'healthy_user',
				apiKey: 'lfm_key_b'
			}),
			enabled: true,
			syncInbound: true
		});

		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('user=rate_limited_user')) {
				return Promise.resolve(
					new Response('Too Many Requests', {
						status: 429,
						headers: { 'Retry-After': '120' }
					})
				);
			}
			return Promise.resolve(
				new Response(
					JSON.stringify({
						recenttracks: {
							track: [
								{
									name: 'Teardrop',
									artist: { '#text': 'Massive Attack' },
									album: { '#text': 'Mezzanine' },
									date: { uts: String(Math.floor(Date.parse('2026-12-20T11:05:00Z') / 1000)) }
								}
							],
							'@attr': { totalPages: '1', total: '1', page: '1' }
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);
		});

		const t0 = new Date('2026-12-20T11:10:00Z');
		const pass1 = await runStreamingPollPass({ now: t0 });
		expect(pass1).toEqual({ checked: 2, synced: 1, skippedBackoff: 0, errors: 1 });

		// Mirror A watermark untouched, lastError recorded, backoff set for 120s
		const [afterA] = await db.select().from(mirrors).where(eq(mirrors.id, mirrorA.id));
		expect(afterA?.watermarkAt?.toISOString()).toBe(watermarkA.toISOString());
		expect(afterA?.lastError).toContain('rate limit');
		const backoff = getStreamingMirrorBackoff(mirrorA.id);
		expect(backoff?.nextAttemptAt).toBe(t0.getTime() + 120_000);

		// Mirror B recorded its listen
		const bScrobbles = await db.select().from(scrobbles).where(eq(scrobbles.actorId, actorBId));
		expect(bScrobbles).toHaveLength(1);
		expect(bScrobbles[0].trackName).toBe('Teardrop');

		// 30s later, Mirror A is skipped due to backoff while Mirror B still polls
		const t1 = new Date(t0.getTime() + 30_000);
		const pass2 = await runStreamingPollPass({ now: t1 });
		expect(pass2.skippedBackoff).toBe(1);
		expect(pass2.synced).toBe(1);
	});
});

describe('Streaming pollers: ListenBrainz connector', () => {
	it('polls listens with min_ts and playing-now with optional Authorization token', async () => {
		const wm = new Date('2026-12-21T08:00:00Z');
		await db.insert(mirrors).values({
			actorId: actorAId,
			provider: 'listenbrainz',
			handle: 'alice_lb',
			credentialsEnc: encryptStreamingCredentials({
				provider: 'listenbrainz',
				username: 'alice_lb',
				userToken: 'lb_secret_tok'
			}),
			watermarkAt: wm,
			enabled: true,
			syncInbound: true
		});

		const authHeaders: string[] = [];
		const urls: string[] = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			urls.push(url);
			const hdrs = new Headers(init?.headers);
			authHeaders.push(hdrs.get('authorization') || '');

			if (url.includes('/playing-now')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							payload: {
								playing_now: true,
								listens: [
									{
										playing_now: true,
										track_metadata: {
											track_name: 'Windowlicker',
											artist_name: 'Aphex Twin',
											release_name: 'Windowlicker EP',
											additional_info: { duration_ms: 367_000 }
										}
									}
								]
							}
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}

			return Promise.resolve(
				new Response(
					JSON.stringify({
						payload: {
							listens: [
								{
									listened_at: Math.floor(Date.parse('2026-12-21T08:10:00Z') / 1000),
									track_metadata: {
										track_name: 'Xtal',
										artist_name: 'Aphex Twin',
										release_name: 'Selected Ambient Works 85-92',
										additional_info: {
											duration_ms: 294_000,
											media_player: 'Strawberry'
										}
									}
								}
							]
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);
		});

		const res = await syncActorStreamingMirror(actorAId, 'listenbrainz');
		expect(res.imported).toBe(1);
		expect(res.nowPlayingUpdated).toBe(true);
		expect(urls[0]).toContain(`min_ts=${Math.floor(wm.getTime() / 1000)}`);
		expect(authHeaders[0]).toBe('Token lb_secret_tok');

		const [np] = await db.select().from(nowPlaying).where(eq(nowPlaying.actorId, actorAId));
		expect(np?.trackName).toBe('Windowlicker');
	});
});

describe('Streaming pollers: Spotify OAuth PKCE & polling', () => {
	it('handles OAuth PKCE auth + callback, token refresh, recently-played, currently-playing, and revoked tokens', async () => {
		process.env.SPOTIFY_CLIENT_ID = 'sp_client_id';
		process.env.SPOTIFY_CLIENT_SECRET = 'sp_client_secret';

		// 1. Initiate OAuth PKCE flow via GET /api/mirrors/spotify/auth
		const cookieJar = new Map<string, string>();
		const mockCookies = {
			get: (name: string) => cookieJar.get(name),
			set: (name: string, val: string) => {
				cookieJar.set(name, val);
			},
			delete: (name: string) => {
				cookieJar.delete(name);
			}
		};

		const authRes = await spotifyAuthRoute({
			locals: makeAuthLocals(actorAId, 'stream_a'),
			url: new URL('http://localhost:5173/api/mirrors/spotify/auth'),
			cookies: mockCookies
		} as unknown as Parameters<typeof spotifyAuthRoute>[0]);

		expect(authRes.status).toBe(302);
		const location = authRes.headers.get('location') || '';
		const authUrl = new URL(location);
		expect(authUrl.origin).toBe('https://accounts.spotify.com');
		expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
		expect(authUrl.searchParams.get('scope')).toContain('user-read-recently-played');
		const state = authUrl.searchParams.get('state')!;
		expect(cookieJar.has(SPOTIFY_OAUTH_COOKIE_NAME)).toBe(true);

		const parsedCookie = parseSpotifyOAuthCookie(cookieJar.get(SPOTIFY_OAUTH_COOKIE_NAME));
		expect(parsedCookie?.state).toBe(state);
		expect(parsedCookie?.actorId).toBe(actorAId);

		// 2. Complete OAuth callback
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url === 'https://accounts.spotify.com/api/token') {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							access_token: 'sp_access_1',
							refresh_token: 'sp_refresh_1',
							expires_in: 3600,
							scope: 'user-read-recently-played user-read-currently-playing'
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (url === 'https://api.spotify.com/v1/me') {
				return Promise.resolve(
					new Response(JSON.stringify({ id: 'sp_user_1', display_name: 'alice.music' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			if (url.includes('/v1/me/player/recently-played')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							items: [
								{
									played_at: '2026-12-22T12:00:00.000Z',
									track: {
										name: 'Breathe (In the Air)',
										duration_ms: 169_000,
										artists: [{ name: 'Pink Floyd' }],
										album: { name: 'The Dark Side of the Moon' }
									}
								}
							]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (url.includes('/v1/me/player/currently-playing')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							is_playing: true,
							currently_playing_type: 'track',
							item: {
								name: 'Time',
								duration_ms: 413_000,
								artists: [{ name: 'Pink Floyd' }],
								album: { name: 'The Dark Side of the Moon' }
							}
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			return Promise.resolve(new Response('Not found', { status: 404 }));
		});

		let redirectTarget = '';
		try {
			await spotifyCallbackRoute({
				locals: makeAuthLocals(actorAId, 'stream_a'),
				url: new URL(
					`http://localhost:5173/api/mirrors/spotify/callback?code=auth_code_123&state=${encodeURIComponent(state)}`
				),
				cookies: mockCookies
			} as unknown as Parameters<typeof spotifyCallbackRoute>[0]);
		} catch (err) {
			if (err && typeof err === 'object' && 'location' in err) {
				redirectTarget = String(err.location);
			} else {
				throw err;
			}
		}

		expect(redirectTarget).toBe('/settings?tab=streaming&spotify=connected');

		const [spMirror] = await db
			.select()
			.from(mirrors)
			.where(and(eq(mirrors.actorId, actorAId), eq(mirrors.provider, 'spotify')));
		expect(spMirror).toBeDefined();
		expect(spMirror.handle).toBe('alice.music');
		expect(spMirror.watermarkAt?.toISOString()).toBe('2026-12-22T12:00:00.000Z');

		const [np] = await db.select().from(nowPlaying).where(eq(nowPlaying.actorId, actorAId));
		expect(np?.trackName).toBe('Time');

		// 3. Simulate expired access token + revoked refresh token (invalid_grant)
		await db
			.update(mirrors)
			.set({
				credentialsEnc: encryptStreamingCredentials({
					provider: 'spotify',
					accessToken: 'expired_tok',
					refreshToken: 'revoked_refresh',
					expiresAt: Date.now() - 10_000
				})
			})
			.where(eq(mirrors.id, spMirror.id));

		vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
			Promise.resolve(
				new Response(JSON.stringify({ error: 'invalid_grant' }), {
					status: 400,
					headers: { 'Content-Type': 'application/json' }
				})
			)
		);

		await expect(syncActorStreamingMirror(actorAId, 'spotify', { manual: true })).rejects.toThrow(
			StreamingAuthError
		);

		const [failedMirror] = await db.select().from(mirrors).where(eq(mirrors.id, spMirror.id));
		expect(failedMirror?.lastError).toContain('reconnect Spotify');
		// Watermark preserved on auth failure
		expect(failedMirror?.watermarkAt?.toISOString()).toBe('2026-12-22T12:00:00.000Z');
	});

	it('creates valid PKCE code challenge', () => {
		process.env.SPOTIFY_CLIENT_ID = 'cid';
		process.env.SPOTIFY_CLIENT_SECRET = 'csec';
		const flow = createSpotifyAuthFlow({
			actorId: actorAId,
			redirectUri: 'https://fediscrobble.app/api/mirrors/spotify/callback'
		});
		expect(flow.codeVerifier.length).toBeGreaterThanOrEqual(43);
		expect(flow.codeChallenge.length).toBe(43);
		expect(flow.authorizeUrl).toContain('code_challenge_method=S256');
	});

	it('rejects plaintext JSON, malformed v1:, and tampered Spotify OAuth cookies while preserving legacy decryptSecret', async () => {
		// Legacy decryptSecret still returns plaintext database values verbatim
		expect(decryptSecret('legacy-plaintext-token')).toBe('legacy-plaintext-token');
		expect(() => decryptStrictSecret('')).toThrow();
		expect(() => decryptStrictSecret('legacy-plaintext-token')).toThrow();

		const validPayload = {
			state: 'sp-state-123',
			codeVerifier: 'sp-verifier-123',
			actorId: actorAId,
			redirectUri: 'https://fediscrobble.app/api/mirrors/spotify/callback',
			createdAt: Date.now()
		};

		// Valid encrypted cookie parses cleanly
		const encrypted = encryptSecret(JSON.stringify(validPayload));
		expect(parseSpotifyOAuthCookie(encrypted)).toEqual(validPayload);

		// Plaintext JSON cookie is rejected
		expect(parseSpotifyOAuthCookie(JSON.stringify(validPayload))).toBeNull();

		// Malformed v1: strings are rejected
		expect(parseSpotifyOAuthCookie('v1:bad')).toBeNull();
		expect(parseSpotifyOAuthCookie('v1:0011:2233:4455')).toBeNull();

		// Tampered ciphertext is rejected
		const parts = encrypted.split(':');
		const tamperedHex = (parts[3].startsWith('0') ? 'f' : '0') + parts[3].slice(1);
		expect(
			parseSpotifyOAuthCookie(`${parts[0]}:${parts[1]}:${parts[2]}:${tamperedHex}`)
		).toBeNull();

		// Callback rejects plaintext JSON cookie with session expired redirect without calling fetch
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const cookieJar = new Map<string, string>([
			[SPOTIFY_OAUTH_COOKIE_NAME, JSON.stringify(validPayload)]
		]);
		const mockCookies = {
			get: (name: string) => cookieJar.get(name),
			set: (name: string, val: string) => {
				cookieJar.set(name, val);
			},
			delete: (name: string) => {
				cookieJar.delete(name);
			}
		};

		await expect(
			spotifyCallbackRoute({
				locals: makeAuthLocals(actorAId, 'stream_a'),
				url: new URL(
					'http://localhost:5173/api/mirrors/spotify/callback?code=TEST_CODE&state=sp-state-123'
				),
				cookies: mockCookies
			} as unknown as Parameters<typeof spotifyCallbackRoute>[0])
		).rejects.toMatchObject({
			status: 302,
			location: expect.stringContaining('session+expired') as string
		});
		expect(fetchSpy).not.toHaveBeenCalled();

		// Fails closed when ENCRYPTION_KEY is missing in production
		process.env.NODE_ENV = 'production';
		delete process.env.ENCRYPTION_KEY;
		expect(parseSpotifyOAuthCookie(encrypted)).toBeNull();
	});
});

describe('Streaming pollers: REST endpoints (/api/mirrors/streaming)', () => {
	it('supports POST save, GET list, POST toggle, POST sync, and DELETE immediate credential removal', async () => {
		const locals = makeAuthLocals(actorAId, 'stream_a');

		// Save ListenBrainz mirror
		const postRes = await saveStreamingRoute({
			locals,
			request: new Request('http://localhost/api/mirrors/streaming', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					provider: 'listenbrainz',
					username: 'alice_lb',
					userToken: 'lb_tok_secret'
				})
			})
		} as unknown as Parameters<typeof saveStreamingRoute>[0]);

		expect(postRes.status).toBe(200);
		const postJson = (await postRes.json()) as {
			mirror: { provider: string; handle: string; enabled: boolean; hasCredentials: boolean };
		};
		expect(postJson.mirror).toMatchObject({
			provider: 'listenbrainz',
			handle: 'alice_lb',
			enabled: true,
			hasCredentials: true
		});

		// GET returns sanitized mirrors (no raw secret)
		const getRes = await getStreamingRoute({
			locals
		} as unknown as Parameters<typeof getStreamingRoute>[0]);
		const getText = await getRes.text();
		expect(getText).not.toContain('lb_tok_secret');
		const getJson = JSON.parse(getText) as { mirrors: Array<{ provider: string }> };
		expect(getJson.mirrors).toHaveLength(1);
		expect(getJson.mirrors[0].provider).toBe('listenbrainz');

		// Toggle enabled -> false
		const toggleRes = await saveStreamingRoute({
			locals,
			request: new Request('http://localhost/api/mirrors/streaming', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ provider: 'listenbrainz', enabled: false })
			})
		} as unknown as Parameters<typeof saveStreamingRoute>[0]);
		const toggleJson = (await toggleRes.json()) as { mirror: { enabled: boolean } };
		expect(toggleJson.mirror.enabled).toBe(false);

		// Manual sync still works when toggled off
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/playing-now')) {
				return Promise.resolve(
					new Response(JSON.stringify({ payload: { playing_now: false, listens: [] } }), {
						status: 200
					})
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify({ payload: { listens: [] } }), { status: 200 })
			);
		});

		const syncRes = await syncStreamingRoute({
			locals,
			request: new Request('http://localhost/api/mirrors/streaming/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ provider: 'listenbrainz' })
			})
		} as unknown as Parameters<typeof syncStreamingRoute>[0]);
		expect(syncRes.status).toBe(200);

		// Rate limit returns HTTP 429 with Retry-After
		vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
			Promise.resolve(new Response('Slow down', { status: 429, headers: { 'Retry-After': '45' } }))
		);
		const rlRes = await syncStreamingRoute({
			locals,
			request: new Request('http://localhost/api/mirrors/streaming/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ provider: 'listenbrainz' })
			})
		} as unknown as Parameters<typeof syncStreamingRoute>[0]);
		expect(rlRes.status).toBe(429);
		expect(rlRes.headers.get('retry-after')).toBe('45');

		// DELETE removes mirrors row and credentials immediately
		const delRes = await deleteStreamingRoute({
			locals,
			url: new URL('http://localhost/api/mirrors/streaming?provider=listenbrainz'),
			request: new Request('http://localhost/api/mirrors/streaming?provider=listenbrainz', {
				method: 'DELETE'
			})
		} as unknown as Parameters<typeof deleteStreamingRoute>[0]);
		expect(delRes.status).toBe(200);

		const remaining = await db
			.select()
			.from(mirrors)
			.where(and(eq(mirrors.actorId, actorAId), eq(mirrors.provider, 'listenbrainz')));
		expect(remaining).toHaveLength(0);
	});
});

describe('StreamingRateLimitError', () => {
	it('clamps retryAfterSeconds to at least 1', () => {
		const err = new StreamingRateLimitError('limited', 0);
		expect(err.retryAfterSeconds).toBe(1);
	});
});

describe('Streaming pollers: concurrency coalescing', () => {
	it('coalesces concurrent syncActorStreamingMirror calls into a single upstream fetch pass', async () => {
		await db.insert(mirrors).values({
			actorId: actorAId,
			provider: 'listenbrainz',
			handle: 'coalesce_lb',
			credentialsEnc: encryptStreamingCredentials({
				provider: 'listenbrainz',
				username: 'coalesce_lb'
			}),
			enabled: true,
			syncInbound: true
		});

		let fetchCount = 0;
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			fetchCount += 1;
			await new Promise((resolve) => setTimeout(resolve, 25));
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/playing-now')) {
				return new Response(JSON.stringify({ payload: { playing_now: false, listens: [] } }), {
					status: 200
				});
			}
			return new Response(JSON.stringify({ payload: { listens: [] } }), { status: 200 });
		});

		const [res1, res2] = await Promise.all([
			syncActorStreamingMirror(actorAId, 'listenbrainz', { manual: true }),
			syncActorStreamingMirror(actorAId, 'listenbrainz', { manual: true })
		]);

		expect(res1).toEqual(res2);
		// 1 listens request + 1 playing-now request (not 4)
		expect(fetchCount).toBe(2);
	});

	it('issues ListenBrainz listens and playing-now requests concurrently and preserves error precedence', async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		let releaseBarrier!: () => void;
		const bothStarted = new Promise<void>((resolve) => {
			releaseBarrier = resolve;
		});
		let startedCount = 0;

		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			inFlight += 1;
			maxInFlight = Math.max(maxInFlight, inFlight);
			startedCount += 1;
			if (startedCount === 2) {
				releaseBarrier();
			}
			await bothStarted;
			inFlight -= 1;

			if (url.includes('/playing-now')) {
				return new Response(
					JSON.stringify({
						payload: {
							playing_now: true,
							listens: [
								{
									playing_now: true,
									track_metadata: {
										track_name: 'Nude',
										artist_name: 'Radiohead'
									}
								}
							]
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}

			return new Response(JSON.stringify({ payload: { listens: [] } }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		});

		const result = await listenBrainzConnector.poll({
			actorId: actorAId,
			mirrorId: 'lb_mirror_1',
			handle: 'alice_lb',
			credentials: { provider: 'listenbrainz', username: 'alice_lb' },
			watermarkAt: null,
			visibility: 'public'
		});

		expect(maxInFlight).toBe(2);
		expect(result.nowPlaying?.trackName).toBe('Nude');

		// Error precedence: /listens 401 takes precedence over /playing-now 429
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/playing-now')) {
				return Promise.resolve(
					new Response('Rate limited', { status: 429, headers: { 'Retry-After': '45' } })
				);
			}
			return Promise.resolve(new Response('Unauthorized', { status: 401 }));
		});

		await expect(
			listenBrainzConnector.poll({
				actorId: actorAId,
				mirrorId: 'lb_mirror_1',
				handle: 'alice_lb',
				credentials: { provider: 'listenbrainz', username: 'alice_lb' },
				watermarkAt: null,
				visibility: 'public'
			})
		).rejects.toThrow(StreamingAuthError);

		// /playing-now 429 still surfaces when /listens succeeds
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/playing-now')) {
				return Promise.resolve(
					new Response('Rate limited', { status: 429, headers: { 'Retry-After': '25' } })
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify({ payload: { listens: [] } }), { status: 200 })
			);
		});

		await expect(
			listenBrainzConnector.poll({
				actorId: actorAId,
				mirrorId: 'lb_mirror_1',
				handle: 'alice_lb',
				credentials: { provider: 'listenbrainz', username: 'alice_lb' },
				watermarkAt: null,
				visibility: 'public'
			})
		).rejects.toThrow(StreamingRateLimitError);
	});

	it('issues Spotify endpoints concurrently and coalesces simultaneous 401 token refreshes into one request', async () => {
		process.env.SPOTIFY_CLIENT_ID = 'sp_client_id';
		process.env.SPOTIFY_CLIENT_SECRET = 'sp_client_secret';

		let initialInFlight = 0;
		let maxInitialInFlight = 0;
		let initialStarted = 0;
		let releaseInitial!: () => void;
		const bothInitialStarted = new Promise<void>((resolve) => {
			releaseInitial = resolve;
		});
		let tokenRefreshCalls = 0;

		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url === 'https://accounts.spotify.com/api/token') {
				tokenRefreshCalls += 1;
				await new Promise((resolve) => setTimeout(resolve, 15));
				return new Response(
					JSON.stringify({
						access_token: 'fresh_access_tok',
						refresh_token: 'rotated_refresh_tok',
						expires_in: 3600
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}

			const authHeader = new Headers(init?.headers).get('authorization');
			if (authHeader === 'Bearer stale_access_tok') {
				initialInFlight += 1;
				maxInitialInFlight = Math.max(maxInitialInFlight, initialInFlight);
				initialStarted += 1;
				if (initialStarted === 2) {
					releaseInitial();
				}
				await bothInitialStarted;
				initialInFlight -= 1;
				return new Response('Unauthorized', { status: 401 });
			}

			expect(authHeader).toBe('Bearer fresh_access_tok');
			if (url.includes('/v1/me/player/currently-playing')) {
				return new Response(
					JSON.stringify({
						is_playing: true,
						currently_playing_type: 'track',
						item: {
							name: 'Everything In Its Right Place',
							duration_ms: 251_000,
							artists: [{ name: 'Radiohead' }],
							album: { name: 'Kid A' }
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ items: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		});

		const result = await spotifyConnector.poll({
			actorId: actorAId,
			mirrorId: 'sp_mirror_1',
			handle: 'alice.music',
			credentials: {
				provider: 'spotify',
				accessToken: 'stale_access_tok',
				refreshToken: 'orig_refresh_tok',
				expiresAt: Date.now() + 3600_000
			},
			watermarkAt: null,
			visibility: 'public'
		});

		expect(maxInitialInFlight).toBe(2);
		expect(tokenRefreshCalls).toBe(1);
		expect(result.nowPlaying?.trackName).toBe('Everything In Its Right Place');
		expect(result.updatedCredentials).toMatchObject({
			provider: 'spotify',
			accessToken: 'fresh_access_tok',
			refreshToken: 'rotated_refresh_tok'
		});
	});

	it('runs due mirrors in runStreamingPollPass with bounded concurrency, isolates slow mirrors, and uses one joined read query', async () => {
		const extraActorIds: string[] = [];
		try {
			// Create 6 active ListenBrainz mirrors across 6 distinct actors (1 slow + 5 fast)
			for (let i = 0; i < 6; i++) {
				const [actor] = await db
					.insert(actors)
					.values({
						uri: `https://fediscrobble.app/users/pool_user_${i}`,
						handle: `@pool_user_${i}@fediscrobble.app`,
						displayName: `Pool User ${i}`,
						isLocal: true
					})
					.returning({ id: actors.id });
				extraActorIds.push(actor.id);

				await db.insert(localAccounts).values({
					actorId: actor.id,
					username: `pool_user_${i}`,
					instanceDomain: 'mastodon.social',
					mastodonActorUri: `https://mastodon.social/@pool_user_${i}`,
					accessToken: `tok_pool_${i}`,
					defaultVisibility: 'unlisted'
				});

				await db.insert(mirrors).values({
					actorId: actor.id,
					provider: 'listenbrainz',
					handle: `pool_lb_${i}`,
					credentialsEnc: encryptStreamingCredentials({
						provider: 'listenbrainz',
						username: `pool_lb_${i}`
					}),
					enabled: true,
					syncInbound: true
				});
			}

			const activeUsers = new Set<string>();
			let maxConcurrentMirrors = 0;
			const completedOrder: string[] = [];
			let slowDoneAt = 0;
			let lastFastDoneAt = 0;

			const selectSpy = vi.spyOn(db, 'select');
			vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				const match = /pool_lb_(\d+)/.exec(url);
				const idx = match ? Number(match[1]) : -1;
				const key = `pool_lb_${idx}`;
				const isPlayingNow = url.includes('/playing-now');

				if (!isPlayingNow) {
					activeUsers.add(key);
					maxConcurrentMirrors = Math.max(maxConcurrentMirrors, activeUsers.size);
				}

				const delayMs = idx === 0 ? 120 : 10;
				await new Promise((resolve) => setTimeout(resolve, delayMs));

				if (isPlayingNow) {
					activeUsers.delete(key);
					completedOrder.push(key);
					const now = performance.now();
					if (idx === 0) slowDoneAt = now;
					else lastFastDoneAt = Math.max(lastFastDoneAt, now);
					return new Response(JSON.stringify({ payload: { playing_now: false, listens: [] } }), {
						status: 200
					});
				}
				return new Response(JSON.stringify({ payload: { listens: [] } }), { status: 200 });
			});

			const summary = await runStreamingPollPass({ concurrency: 3 });

			expect(summary).toEqual({ checked: 6, synced: 6, skippedBackoff: 0, errors: 0 });
			// Bounded worker pool: never exceeds configured concurrency of 3, and actually ran >1 concurrently
			expect(maxConcurrentMirrors).toBeGreaterThan(1);
			expect(maxConcurrentMirrors).toBeLessThanOrEqual(3);
			// Slow mirror (pool_lb_0) did not block the 5 fast mirrors
			expect(lastFastDoneAt).toBeLessThan(slowDoneAt);
			expect(completedOrder[completedOrder.length - 1]).toBe('pool_lb_0');
			// Single joined read query instead of 2M + 1 (which would be 13)
			expect(selectSpy).toHaveBeenCalledTimes(1);
		} finally {
			for (const id of extraActorIds) {
				await db.delete(actors).where(eq(actors.id, id));
			}
		}
	});

	it('syncs multiple enabled providers in parallel in POST /api/mirrors/streaming/sync and returns both results and errors', async () => {
		const locals = makeAuthLocals(actorAId, 'stream_a');

		await db.insert(mirrors).values([
			{
				actorId: actorAId,
				provider: 'lastfm',
				handle: 'alice_fm',
				credentialsEnc: encryptStreamingCredentials({
					provider: 'lastfm',
					username: 'alice_fm',
					apiKey: 'lfm_key_123'
				}),
				enabled: true,
				syncInbound: true
			},
			{
				actorId: actorAId,
				provider: 'listenbrainz',
				handle: 'alice_lb',
				credentialsEnc: encryptStreamingCredentials({
					provider: 'listenbrainz',
					username: 'alice_lb'
				}),
				enabled: true,
				syncInbound: true
			}
		]);

		let activeProviders = 0;
		let maxConcurrentProviders = 0;
		const seenProviders = new Set<string>();
		let releaseBarrier!: () => void;
		const bothProvidersStarted = new Promise<void>((resolve) => {
			releaseBarrier = resolve;
		});

		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const provider = url.includes('audioscrobbler.com') ? 'lastfm' : 'listenbrainz';
			if (!seenProviders.has(provider)) {
				seenProviders.add(provider);
				activeProviders += 1;
				maxConcurrentProviders = Math.max(maxConcurrentProviders, activeProviders);
				if (seenProviders.size === 2) {
					releaseBarrier();
				}
			}
			await bothProvidersStarted;

			if (provider === 'lastfm') {
				return new Response('Upstream error', { status: 500 });
			}
			if (url.includes('/playing-now')) {
				return new Response(JSON.stringify({ payload: { playing_now: false, listens: [] } }), {
					status: 200
				});
			}
			return new Response(JSON.stringify({ payload: { listens: [] } }), { status: 200 });
		});

		const res = await syncStreamingRoute({
			locals,
			request: new Request('http://localhost/api/mirrors/streaming/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({})
			})
		} as unknown as Parameters<typeof syncStreamingRoute>[0]);

		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			status: string;
			results: Array<{ provider: string }>;
			errors: Array<{ provider: string; message: string }>;
		};
		expect(body.status).toBe('ok');
		expect(maxConcurrentProviders).toBe(2);
		expect(body.results).toHaveLength(1);
		expect(body.results[0].provider).toBe('listenbrainz');
		expect(body.errors).toHaveLength(1);
		expect(body.errors[0].provider).toBe('lastfm');
		expect(body.errors[0].message).toBeTruthy();
	});

	it('walks oldest-first 10-page chunks for Last.fm incremental outages >2000 plays', async () => {
		const initialWatermark = new Date('2025-12-10T00:00:00Z');
		await db.insert(mirrors).values({
			actorId: actorAId,
			provider: 'lastfm',
			handle: 'outage_user',
			credentialsEnc: encryptStreamingCredentials({
				provider: 'lastfm',
				username: 'outage_user',
				apiKey: 'lfm_outage_key'
			}),
			watermarkAt: initialWatermark,
			enabled: true,
			syncInbound: true
		});

		const requestedPages: number[] = [];
		const baseSec = Math.floor(Date.parse('2025-12-11T00:00:00Z') / 1000);
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = new URL(
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
			);
			const page = Number(url.searchParams.get('page') ?? '1');
			const limit = Number(url.searchParams.get('limit') ?? '50');
			expect(limit).toBe(200);
			requestedPages.push(page);
			// Simulate 12 total pages (>2,000 plays): poll must fetch page 1, then 12 down to 3 (10 oldest pages)
			const uts = baseSec + (13 - page) * 300;
			return Promise.resolve(
				new Response(
					JSON.stringify({
						recenttracks: {
							track: [
								{
									name: `Outage Track p${page}`,
									artist: { '#text': 'Outage Band' },
									album: { '#text': 'Outage LP' },
									date: { uts: String(uts) }
								}
							],
							'@attr': { totalPages: '12', total: '2400', page: String(page) }
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);
		});

		const res = await syncActorStreamingMirror(actorAId, 'lastfm');
		expect(requestedPages).toEqual([1, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
		expect(res.fetched).toBe(10);
		const [after] = await db
			.select()
			.from(mirrors)
			.where(and(eq(mirrors.actorId, actorAId), eq(mirrors.provider, 'lastfm')));
		// Watermark advances only to page 3's timestamp (never skipping pages 2 or 1)
		expect(after?.watermarkAt?.getTime()).toBe((baseSec + (13 - 3) * 300) * 1000);
	});
});
