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
	discoverFediScrobbleProfile,
	registerFediScrobblePillElement,
	shouldShowPostListeningPill
} from '../../../packages/fediscrobble-pill/index';

let pillActorId: string;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/pilluser',
			handle: '@pilluser@fediscrobble.app',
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
			'https://fediscrobble.app/api/v1/actors/pilluser/at?ts=2026-12-08T15:01:30Z'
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
			'https://fediscrobble.app/api/v1/actors/pilluser/at?ts=2026-12-08T14:00:10Z'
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
			`https://fediscrobble.app/api/v1/actors/pilluser/at?ts=${encodeURIComponent(nowIso)}`
		);
		const liveRes = await getAtRoute({
			params: { handle: 'pilluser' },
			url: liveUrl
		} as Parameters<typeof getAtRoute>[0]);
		const live = (await liveRes.json()) as { matched: boolean; live: boolean; track: string };
		expect(live).toMatchObject({ matched: true, live: true, track: 'Windowlicker' });
	});

	it('supports batched POST /api/v1/actors/{handle}/at lookups for timelines', async () => {
		const req = new Request('https://fediscrobble.app/api/v1/actors/pilluser/at', {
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

		// Extreme out-of-range timestamps must be rejected with 400
		const extremeRes = await getAtRoute({
			params: { handle: 'pilluser' },
			url: new URL(
				'https://fediscrobble.app/api/v1/actors/pilluser/at?ts=1970-01-01T00:00:00Z,2099-01-01T00:00:00Z'
			)
		} as Parameters<typeof getAtRoute>[0]);
		expect(extremeRes.status).toBe(400);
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
					'<a href="https://fediscrobble.app/users/jason" rel="me nofollow noopener">fediscrobble.app/users/jason</a>',
				verified_at: '2026-12-08T12:00:00Z'
			}
		]);

		expect(profile).toEqual({
			origin: 'https://fediscrobble.app',
			handle: 'jason',
			profileUrl: 'https://fediscrobble.app/users/jason',
			verified: true,
			source: 'field'
		});

		const shortProfile = discoverFediScrobbleProfile([
			{
				name: 'Listening',
				value: '<a href="https://fediscrobble.app/@jason" rel="me">@jason</a>',
				verified_at: '2026-12-08T12:00:00Z'
			}
		]);
		expect(shortProfile?.handle).toBe('jason');
		expect(shortProfile?.source).toBe('field');

		const bioProfile = discoverFediScrobbleProfile([], {
			note: '<p>Scrobbling at <a href="https://fediscrobble.app/@jcrabapple">@jcrabapple</a></p>'
		});
		expect(bioProfile?.handle).toBe('jcrabapple');
		expect(bioProfile?.source).toBe('bio');

		// Arbitrary self-hosted custom domain in bio preceded by a FediScrobble/scrobble label
		const customBioProfile = discoverFediScrobbleProfile([], {
			note: '<p>FediScrobble: <a href="https://music.example.org/@alice">music.example.org/@alice</a></p>'
		});
		expect(customBioProfile).toEqual({
			origin: 'https://music.example.org',
			handle: 'alice',
			profileUrl: 'https://music.example.org/users/alice',
			verified: false,
			source: 'bio'
		});

		// Generic "music" mention in bio must NOT false-positive on Mastodon links
		const genericBio = discoverFediScrobbleProfile([], {
			note: '<p>Huge music fan! Follow <a href="https://mastodon.social/@band">@band</a></p>'
		});
		expect(genericBio).toBeNull();

		// Mentioning FediScrobble in an earlier sentence/line must NOT bleed into an adjacent Mastodon link
		const bleedBio = discoverFediScrobbleProfile([], {
			note: '<p>Building FediScrobble! Follow my alt: <a href="https://dmv.community/@alt">@alt</a></p>'
		});
		expect(bleedBio).toBeNull();

		// knownHosts accepts full origins as well as bare hostnames
		const knownOriginBio = discoverFediScrobbleProfile([], {
			note: '<p><a href="https://tunes.example.net/@bob">@bob</a></p>',
			knownHosts: ['https://tunes.example.net']
		});
		expect(knownOriginBio?.origin).toBe('https://tunes.example.net');
		expect(knownOriginBio?.handle).toBe('bob');

		expect(
			discoverFediScrobbleProfile(
				[{ name: 'Listening', value: 'https://fediscrobble.app/users/jason' }],
				{ requireVerified: true }
			)
		).toBeNull();

		// Malformed percent-encoding in URL must not throw URIError
		expect(() =>
			discoverFediScrobbleProfile([
				{ name: 'Listening', value: '<a href="https://fediscrobble.app/@100%">@100%</a>' }
			])
		).not.toThrow();
		expect(
			discoverFediScrobbleProfile([
				{ name: 'Listening', value: '<a href="https://fediscrobble.app/@100%">@100%</a>' }
			])
		).toBeNull();

		// Reject insecure http:// and loopback/private/LAN origins by default
		const blockedUrls = [
			'http://127.0.0.1:11434/@pwn',
			'http://192.168.1.1/@admin',
			'https://localhost/@alice',
			'https://[::1]/@alice',
			'https://[::ffff:127.0.0.1]/@alice',
			'http://example.com/@alice',
			'https://10.0.0.5/@alice',
			'https://intranet/@alice'
		];
		for (const bad of blockedUrls) {
			expect(discoverFediScrobbleProfile([{ name: 'FediScrobble', value: bad }])).toBeNull();
		}

		// allowInsecureHttp permits local dev origins explicitly
		expect(
			discoverFediScrobbleProfile([{ name: 'FediScrobble', value: 'http://127.0.0.1:5173/@dev' }], {
				allowInsecureHttp: true
			})
		).toEqual({
			origin: 'http://127.0.0.1:5173',
			handle: 'dev',
			profileUrl: 'http://127.0.0.1:5173/users/dev',
			verified: false,
			source: 'field'
		});
	});

	it('gates post-time pill eligibility for DMs, replies, and quote posts', () => {
		const original = {
			visibility: 'public',
			in_reply_to_id: null,
			in_reply_to_account_id: null,
			quote: null
		};
		const reply = {
			visibility: 'public',
			in_reply_to_id: '123',
			in_reply_to_account_id: '456',
			quote: null
		};
		const quotePost = {
			visibility: 'public',
			in_reply_to_id: null,
			in_reply_to_account_id: null,
			quote: { state: 'accepted' }
		};
		const dm = {
			visibility: 'direct',
			in_reply_to_id: null,
			in_reply_to_account_id: null,
			quote: null
		};

		// Default: original, reply, and quote allowed; direct messages always skipped
		expect(shouldShowPostListeningPill(original)).toBe(true);
		expect(shouldShowPostListeningPill(reply)).toBe(true);
		expect(shouldShowPostListeningPill(quotePost)).toBe(true);
		expect(shouldShowPostListeningPill(dm)).toBe(false);

		// originalPostsOnly: hides replies and quote posts
		const origOnlyPrefs = { enabled: true, showOnPosts: true, originalPostsOnly: true };
		expect(shouldShowPostListeningPill(original, origOnlyPrefs)).toBe(true);
		expect(shouldShowPostListeningPill(reply, origOnlyPrefs)).toBe(false);
		expect(shouldShowPostListeningPill(quotePost, origOnlyPrefs)).toBe(false);

		// Master disabled or showOnPosts disabled
		expect(
			shouldShowPostListeningPill(original, {
				enabled: false,
				showOnPosts: true,
				originalPostsOnly: false
			})
		).toBe(false);
		expect(
			shouldShowPostListeningPill(original, {
				enabled: true,
				showOnPosts: false,
				originalPostsOnly: false
			})
		).toBe(false);
	});

	it('backs off temporarily when a self-hosted FediScrobble origin is unreachable', async () => {
		const failingFetch = vi.fn<typeof fetch>(() => Promise.reject(new Error('ECONNREFUSED')));
		const client = new FediScrobbleClient({
			fetchImpl: failingFetch,
			batchDelayMs: 5,
			originBackoffMs: 60_000
		});
		const profile = { origin: 'https://offline.example.test', handle: 'nobody' };

		expect(await client.getNowPlaying(profile)).toBeNull();
		expect(failingFetch).toHaveBeenCalledTimes(1);

		// Subsequent calls short-circuit immediately during backoff
		expect(await client.getNowPlaying(profile)).toBeNull();
		expect(await client.getListeningAt(profile, '2026-12-08T15:00:00Z')).toBeNull();
		expect(failingFetch).toHaveBeenCalledTimes(1);

		client.clearCache();
		expect(await client.getNowPlaying(profile)).toBeNull();
		expect(failingFetch).toHaveBeenCalledTimes(2);
	});

	it('coalesces concurrent timeline lookups into one batched POST request and caches results', async () => {
		const mockFetch = vi.fn<typeof fetch>((input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			expect(url).toBe('https://fediscrobble.app/api/v1/actors/pilluser/at');
			expect(init?.method).toBe('POST');
			return Promise.resolve(
				new Response(
					JSON.stringify({
						actor: { url: 'https://fediscrobble.app/users/pilluser' },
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
		const profile = { origin: 'https://fediscrobble.app', handle: 'pilluser' };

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

		// Dangerous non-http(s) URLs from untrusted origins are sanitized back to the HTTPS profile URL
		const xssFetch = vi.fn<typeof fetch>(() =>
			Promise.resolve(
				new Response(
					JSON.stringify({
						playing: true,
						track: 'Evil Song',
						artist: 'Evil Artist',
						url: 'javascript:alert(1)'
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			)
		);
		const safeClient = new FediScrobbleClient({ fetchImpl: xssFetch });
		const sanitized = await safeClient.getNowPlaying({
			origin: 'https://music.example.org',
			handle: 'alice'
		});
		expect(sanitized?.url).toBe('https://music.example.org/users/alice');
	});

	it('keeps hosted fediscrobble-pill.js exports in parity with packages/fediscrobble-pill/index.ts and serves CORS headers', async () => {
		const tsMod = await import('../../../packages/fediscrobble-pill/index');
		const jsUrl = new URL(
			'../../../packages/fediscrobble-pill/dist/fediscrobble-pill.js',
			import.meta.url
		).href;
		const jsMod = (await import(/* @vite-ignore */ jsUrl)) as Record<string, unknown>;
		expect(Object.keys(jsMod).sort()).toEqual(Object.keys(tsMod).sort());

		const sdkRoute = await import('../../routes/sdk/fediscrobble-pill.js/+server');
		const res = await sdkRoute.GET({} as never);
		expect(res.status).toBe(200);
		expect(res.headers.get('access-control-allow-origin')).toBe('*');
		expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
		expect(res.headers.get('content-type')).toContain('text/javascript');
		expect(await res.text()).toContain('registerFediScrobblePillElement');

		const preflight = await sdkRoute.OPTIONS({} as never);
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
	});

	it('renders <fediscrobble-pill> live and post-time anchors without aria-label so visible text provides the accessible name', async () => {
		class MockShadowRoot {
			innerHTML = '';
			querySelector() {
				return null;
			}
		}

		class MockHTMLElement {
			hidden = false;
			isConnected = false;
			private attrs = new Map<string, string>();
			shadowRoot: MockShadowRoot | null = null;

			attachShadow() {
				this.shadowRoot = new MockShadowRoot();
				return this.shadowRoot;
			}
			getAttribute(name: string) {
				return this.attrs.get(name) ?? null;
			}
			hasAttribute(name: string) {
				return this.attrs.has(name);
			}
			setAttribute(name: string, value: string) {
				this.attrs.set(name, value);
			}
		}

		const registry = new Map<string, new () => MockHTMLElement & { connectedCallback(): void }>();
		const mockCustomElements = {
			get(name: string) {
				return registry.get(name);
			},
			define(name: string, ctor: new () => MockHTMLElement & { connectedCallback(): void }) {
				registry.set(name, ctor);
			}
		};

		vi.stubGlobal('HTMLElement', MockHTMLElement);
		vi.stubGlobal('customElements', mockCustomElements);

		try {
			const mockFetch = vi.fn<typeof fetch>((input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.includes('/now-playing')) {
					return Promise.resolve(
						new Response(
							JSON.stringify({
								playing: true,
								track: 'Windowlicker',
								artist: 'Aphex Twin',
								album: 'Windowlicker EP',
								cover_url: 'https://cdn.example.test/cover.jpg',
								url: 'https://fediscrobble.app/users/pilluser'
							}),
							{ status: 200, headers: { 'Content-Type': 'application/json' } }
						)
					);
				}
				return Promise.resolve(
					new Response(
						JSON.stringify({
							matched: true,
							live: false,
							track: 'Roygbiv',
							artist: 'Boards of Canada',
							album: 'Music Has the Right to Children',
							cover_url: null,
							url: 'https://fediscrobble.app/users/pilluser',
							listened_at: '2026-12-08T15:00:00Z',
							delta_seconds: 60
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			});

			const client = new FediScrobbleClient({ fetchImpl: mockFetch, batchDelayMs: 1 });
			const tagName = 'fediscrobble-pill-a11y-test';
			registerFediScrobblePillElement(tagName, client);

			const PillCtor = registry.get(tagName);
			expect(PillCtor).toBeDefined();

			const extractVisibleAnchorText = (html: string): string => {
				const anchorMatch = html.match(/<a\b[^>]*>([\s\S]*?)<\/a>/);
				expect(anchorMatch).not.toBeNull();
				// Strip aria-hidden elements and HTML tags to mirror accessible name computation
				const withoutHidden = anchorMatch![1].replace(
					/<span\b[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/g,
					''
				);
				return withoutHidden
					.replace(/<[^>]+>/g, '')
					.replace(/\s+/g, ' ')
					.trim();
			};

			// 1. Live Now Playing pill
			const liveEl = new PillCtor!();
			liveEl.setAttribute('origin', 'https://fediscrobble.app');
			liveEl.setAttribute('handle', 'pilluser');
			liveEl.isConnected = true;
			liveEl.connectedCallback();
			await vi.waitFor(() => {
				expect(liveEl.shadowRoot?.innerHTML).toContain('<a');
			});

			const liveHtml = liveEl.shadowRoot!.innerHTML;
			expect(liveHtml).not.toMatch(/\baria-label\s*=/);
			expect(liveHtml).toContain('alt=""');
			expect(liveHtml).toContain('<span class="live-dot" aria-hidden="true"></span>');
			expect(extractVisibleAnchorText(liveHtml)).toBe('Listening now · Aphex Twin — Windowlicker');

			// 2. Post-time pill (with ts attribute)
			const postEl = new PillCtor!();
			postEl.setAttribute('origin', 'https://fediscrobble.app');
			postEl.setAttribute('handle', 'pilluser');
			postEl.setAttribute('ts', '2026-12-08T15:01:00Z');
			postEl.isConnected = true;
			postEl.connectedCallback();
			await vi.waitFor(() => {
				expect(postEl.shadowRoot?.innerHTML).toContain('<a');
			});

			const postHtml = postEl.shadowRoot!.innerHTML;
			expect(postHtml).not.toMatch(/\baria-label\s*=/);
			expect(postHtml).toContain('<span class="note" aria-hidden="true">&#9835;</span>');
			expect(extractVisibleAnchorText(postHtml)).toBe('Listening to: Boards of Canada — Roygbiv');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('ships rebuilt hosted /sdk/fediscrobble-pill.js with host blocking and no-referrer artwork', async () => {
		const { GET: getSdk } = await import('../../routes/sdk/fediscrobble-pill.js/+server');
		const res = await getSdk({} as Parameters<typeof getSdk>[0]);
		expect(res.status).toBe(200);
		const js = await res.text();
		expect(js).toContain('isBlockedOriginHost');
		expect(js).toContain('allowInsecureHttp');
		expect(js).toContain('referrerpolicy="no-referrer"');
	});
});
