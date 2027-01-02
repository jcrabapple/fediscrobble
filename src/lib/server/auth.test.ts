import { describe, expect, it, vi } from 'vitest';
import {
	AUTH_ERROR_COOKIE_NAME,
	OAUTH_SCOPES,
	OAUTH_STATE_COOKIE_NAME,
	PROFILE_SYNC_TTL_MS,
	SESSION_COOKIE_NAME,
	createOAuthState,
	createSession,
	generateScrobbleToken,
	getSessionUser,
	hashScrobbleToken,
	isInstanceAdmin,
	normalizeInstanceDomain,
	resolveOAuthInstanceDomain,
	sanitizeUsername,
	syncLocalActorFromMastodon
} from './auth';
import { decryptSecret, encryptSecret } from './crypto';
import { db } from './db';
import { actors, localAccounts, sessions } from './db/schema';
import { eq } from 'drizzle-orm';
import { isPrivateHost } from './url';
import { actions as landingActions, load as landingLoad } from '../../routes/+page.server';
import { POST as loginPost } from '../../routes/auth/login/+server';
import { GET as callbackGet } from '../../routes/auth/callback/+server';

describe('normalizeInstanceDomain', () => {
	it('extracts domain from @user@instance handles', () => {
		expect(normalizeInstanceDomain('@jason@dmv.community')).toBe('dmv.community');
		expect(normalizeInstanceDomain('jason@mastodon.social')).toBe('mastodon.social');
	});

	it('extracts domain from bare domains and URLs', () => {
		expect(normalizeInstanceDomain('https://gts.snakepit.us/@jason')).toBe('gts.snakepit.us');
		expect(normalizeInstanceDomain('DMV.Community')).toBe('dmv.community');
	});

	it('rejects empty, private/loopback, or non-allowlisted domains', () => {
		expect(() => normalizeInstanceDomain('')).toThrow();
		expect(() => normalizeInstanceDomain('not-a-domain')).toThrow();
		expect(() => normalizeInstanceDomain('foo.localhost')).toThrow();
		expect(() => normalizeInstanceDomain('box.local')).toThrow();

		expect(isPrivateHost('[::ffff:127.0.0.1]')).toBe(true);
		expect(isPrivateHost('[::ffff:7f00:1]')).toBe(true);
		expect(isPrivateHost('[2002:7f00:1::]')).toBe(true);
		expect(isPrivateHost('[64:ff9b:1::1]')).toBe(true);
		expect(isPrivateHost('[fec0::1]')).toBe(true);
		expect(isPrivateHost('[100::1]')).toBe(true);
		expect(isPrivateHost('0.0.0.1')).toBe(true);
		expect(isPrivateHost('localhost.')).toBe(true);
		expect(isPrivateHost('dmv.community')).toBe(false);

		// Secrets literally starting with "v1:" must still be encrypted (no bypass)
		const literalPrefix = 'v1:not-actually-ciphertext';
		const enc = encryptSecret(literalPrefix);
		expect(enc).not.toBe(literalPrefix);
		expect(enc.startsWith('v1:')).toBe(true);
		expect(decryptSecret(enc)).toBe(literalPrefix);

		const prevAllowed = process.env.ALLOWED_INSTANCES;
		process.env.ALLOWED_INSTANCES = 'dmv.community, *.trusted.social';
		try {
			expect(normalizeInstanceDomain('@jcrabapple@dmv.community')).toBe('dmv.community');
			expect(normalizeInstanceDomain('alice@sub.trusted.social')).toBe('sub.trusted.social');
			expect(() => normalizeInstanceDomain('bob@unlisted.example')).toThrow(/not enabled/);
		} finally {
			if (prevAllowed === undefined) delete process.env.ALLOWED_INSTANCES;
			else process.env.ALLOWED_INSTANCES = prevAllowed;
		}
	});
});

describe('sanitizeUsername & scrobble tokens', () => {
	it('normalizes usernames safely', () => {
		expect(sanitizeUsername('Jason.Crabtree')).toBe('jason_crabtree');
		expect(sanitizeUsername('---')).toBe('listener');
	});

	it('generates prefixed tokens and deterministic sha256 hashes', () => {
		const token = generateScrobbleToken();
		expect(token.startsWith('fs_')).toBe(true);
		expect(token.length).toBe(51);
		expect(hashScrobbleToken(token)).toBe(hashScrobbleToken(token));
		expect(hashScrobbleToken(token)).not.toBe(token);
	});

	it('redirects externally to Mastodon OAuth authorize URL on POST /auth/login', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (u.includes('/.well-known/webfinger')) {
				return Promise.resolve(new Response('not found', { status: 404 }));
			}
			return Promise.resolve(
				new Response(JSON.stringify({ client_id: 'cid_123', client_secret: 'csec_456' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				})
			);
		});

		try {
			const form = new FormData();
			form.set('handle', '@jason@dmv.community');
			const req = new Request('https://fediscrobble.app/auth/login', {
				method: 'POST',
				body: form
			});
			const res = await loginPost({
				request: req,
				url: new URL(req.url)
			} as Parameters<typeof loginPost>[0]);

			expect(res.status).toBe(302);
			const location = res.headers.get('location') || '';
			expect(location).toContain('https://dmv.community/oauth/authorize?');
			expect(location).toContain('client_id=cid_123');
			const authParams = new URL(location).searchParams;
			expect(authParams.get('scope')).toBe(OAUTH_SCOPES);
			expect(authParams.get('scope')).toContain('write:media');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('blocks cross-instance profile.url spoofing in OAuth callback', async () => {
		const state = await createOAuthState('evil.example', 'https://fediscrobble.app/auth/callback');
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.endsWith('/api/v1/apps')) {
				return Promise.resolve(
					new Response(JSON.stringify({ client_id: 'evil_cid', client_secret: 'evil_sec' }), {
						status: 200
					})
				);
			}
			if (url.endsWith('/oauth/token')) {
				return Promise.resolve(
					new Response(JSON.stringify({ access_token: 'evil_tok' }), { status: 200 })
				);
			}
			if (url.endsWith('/api/v1/accounts/verify_credentials')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							id: '1',
							username: 'jcrabapple',
							acct: 'jcrabapple',
							// Malicious server tries to claim victim's dmv.community profile URL!
							url: 'https://dmv.community/@jcrabapple'
						}),
						{ status: 200 }
					)
				);
			}
			return Promise.resolve(new Response('not found', { status: 404 }));
		});

		const cookieJar = new Map<string, string>([[OAUTH_STATE_COOKIE_NAME, state]]);
		const mockCookies = {
			get: (k: string) => cookieJar.get(k),
			delete: (k: string) => cookieJar.delete(k),
			set: (k: string, v: string) => cookieJar.set(k, v)
		};

		try {
			await expect(
				callbackGet({
					url: new URL(
						`https://fediscrobble.app/auth/callback?code=abc123&state=${encodeURIComponent(state)}`
					),
					cookies: mockCookies
				} as unknown as Parameters<typeof callbackGet>[0])
			).rejects.toMatchObject({ status: 302, location: '/#join' });
			expect(cookieJar.get(AUTH_ERROR_COOKIE_NAME)).toContain('evil.example');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('syncs stale display name and avatar asynchronously in the background without blocking getSessionUser', async () => {
		const id = crypto.randomUUID();
		const staleDate = new Date(Date.now() - PROFILE_SYNC_TTL_MS - 60_000);
		db.insert(actors)
			.values({
				id,
				uri: `https://fediscrobble.app/users/sync_${id}`,
				handle: `@sync_${id}@fediscrobble.app`,
				displayName: 'Old Display Name',
				isLocal: true,
				updatedAt: staleDate
			})
			.run();
		db.insert(localAccounts)
			.values({
				actorId: id,
				username: `sync_${id}`,
				instanceDomain: 'dmv.community',
				mastodonActorUri: `https://dmv.community/@sync_${id}`,
				accessToken: encryptSecret('tok_sync_test')
			})
			.run();

		const cookieJar = new Map<string, string>();
		const mockCookies = {
			get: (k: string) => cookieJar.get(k),
			delete: (k: string) => cookieJar.delete(k),
			set: (k: string, v: string) => cookieJar.set(k, v)
		} as unknown as Parameters<typeof getSessionUser>[0];
		await createSession(id, mockCookies, true);

		let resolveFetch!: (res: Response) => void;
		const deferredFetch = new Promise<Response>((resolve) => {
			resolveFetch = resolve;
		});
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(deferredFetch);

		try {
			// Must return immediately with cached values before fetch settles
			const user = await getSessionUser(mockCookies);
			expect(user).not.toBeNull();
			expect(user!.actor.displayName).toBe('Old Display Name');
			expect(user!.actor.avatarUrl).toBeNull();
			expect(fetchMock).toHaveBeenCalledTimes(1);

			// Resolve the background Mastodon fetch and wait for SQLite update
			resolveFetch(
				new Response(
					JSON.stringify({
						display_name: 'New Display Name',
						avatar: 'https://dmv.community/avatars/new.png'
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);

			await vi.waitFor(async () => {
				const [row] = await db.select().from(actors).where(eq(actors.id, id)).limit(1);
				expect(row.displayName).toBe('New Display Name');
				expect(row.avatarUrl).toBe('https://dmv.community/avatars/new.png');
				expect(row.updatedAt.getTime()).toBeGreaterThan(staleDate.getTime());
			});

			// Subsequent call within TTL returns updated profile and does not re-fetch
			fetchMock.mockClear();
			const freshUser = await getSessionUser(mockCookies);
			expect(freshUser!.actor.displayName).toBe('New Display Name');
			expect(freshUser!.actor.avatarUrl).toBe('https://dmv.community/avatars/new.png');
			expect(fetchMock).not.toHaveBeenCalled();

			// Explicit syncLocalActorFromMastodon remains synchronous and updates even when fresh
			fetchMock.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						display_name: 'Explicit Synced Name',
						avatar: 'https://dmv.community/avatars/newer.png'
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);
			const synced = await syncLocalActorFromMastodon({
				actorId: id,
				username: `sync_${id}`,
				instanceDomain: 'dmv.community',
				accessToken: 'tok_sync_test'
			});
			expect(synced?.displayName).toBe('Explicit Synced Name');
			expect(synced?.avatarUrl).toBe('https://dmv.community/avatars/newer.png');
		} finally {
			resolveFetch(new Response(null, { status: 500 }));
			fetchMock.mockRestore();
		}
	});

	it('deduplicates concurrent stale getSessionUser calls for the same actorId', async () => {
		const id = crypto.randomUUID();
		const staleDate = new Date(Date.now() - PROFILE_SYNC_TTL_MS - 60_000);
		db.insert(actors)
			.values({
				id,
				uri: `https://fediscrobble.app/users/dedup_${id}`,
				handle: `@dedup_${id}@fediscrobble.app`,
				displayName: 'Concurrent Old Name',
				isLocal: true,
				updatedAt: staleDate
			})
			.run();
		db.insert(localAccounts)
			.values({
				actorId: id,
				username: `dedup_${id}`,
				instanceDomain: 'dmv.community',
				mastodonActorUri: `https://dmv.community/@dedup_${id}`,
				accessToken: encryptSecret('tok_dedup_test')
			})
			.run();

		const cookieJar = new Map<string, string>();
		const mockCookies = {
			get: (k: string) => cookieJar.get(k),
			delete: (k: string) => cookieJar.delete(k),
			set: (k: string, v: string) => cookieJar.set(k, v)
		} as unknown as Parameters<typeof getSessionUser>[0];
		await createSession(id, mockCookies, true);

		let resolveFetch!: (res: Response) => void;
		const deferredFetch = new Promise<Response>((resolve) => {
			resolveFetch = resolve;
		});
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockReturnValue(deferredFetch);

		try {
			const results = await Promise.all([
				getSessionUser(mockCookies),
				getSessionUser(mockCookies),
				getSessionUser(mockCookies)
			]);

			for (const user of results) {
				expect(user).not.toBeNull();
				expect(user!.actor.displayName).toBe('Concurrent Old Name');
			}
			expect(fetchMock).toHaveBeenCalledTimes(1);

			resolveFetch(
				new Response(
					JSON.stringify({
						display_name: 'Concurrent New Name',
						avatar: 'https://dmv.community/avatars/dedup.png'
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);

			await vi.waitFor(async () => {
				const [row] = await db.select().from(actors).where(eq(actors.id, id)).limit(1);
				expect(row.displayName).toBe('Concurrent New Name');
			});
		} finally {
			resolveFetch(new Response(null, { status: 500 }));
			fetchMock.mockRestore();
		}
	});

	it('suppresses background sync errors and returns fast when Mastodon is slow or unreachable', async () => {
		const id = crypto.randomUUID();
		const staleDate = new Date(Date.now() - PROFILE_SYNC_TTL_MS - 60_000);
		db.insert(actors)
			.values({
				id,
				uri: `https://fediscrobble.app/users/slow_${id}`,
				handle: `@slow_${id}@fediscrobble.app`,
				displayName: 'Cached Name',
				isLocal: true,
				updatedAt: staleDate
			})
			.run();
		db.insert(localAccounts)
			.values({
				actorId: id,
				username: `slow_${id}`,
				instanceDomain: 'dmv.community',
				mastodonActorUri: `https://dmv.community/@slow_${id}`,
				accessToken: encryptSecret('tok_slow_test')
			})
			.run();

		const cookieJar = new Map<string, string>();
		const mockCookies = {
			get: (k: string) => cookieJar.get(k),
			delete: (k: string) => cookieJar.delete(k),
			set: (k: string, v: string) => cookieJar.set(k, v)
		} as unknown as Parameters<typeof getSessionUser>[0];
		await createSession(id, mockCookies, true);

		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => {
			unhandled.push(reason);
		};
		process.on('unhandledRejection', onUnhandled);

		const timers: ReturnType<typeof setTimeout>[] = [];
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
			() =>
				new Promise((_, reject) => {
					const timer = setTimeout(() => reject(new Error('Mastodon timeout')), 2500);
					timers.push(timer);
				})
		);

		try {
			const start = performance.now();
			const user = await getSessionUser(mockCookies);
			const elapsedMs = performance.now() - start;

			expect(user).not.toBeNull();
			expect(user!.actor.displayName).toBe('Cached Name');
			expect(elapsedMs).toBeLessThan(100);
			expect(fetchMock).toHaveBeenCalledTimes(1);

			// Subsequent call within TTL does not retry immediately
			const retryUser = await getSessionUser(mockCookies);
			expect(retryUser!.actor.displayName).toBe('Cached Name');
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(unhandled).toHaveLength(0);
		} finally {
			for (const t of timers) clearTimeout(t);
			process.off('unhandledRejection', onUnhandled);
			fetchMock.mockRestore();
		}
	});

	it('rejects raw stored session hashes as cookies and denies default first-user admin takeover', async () => {
		const id = crypto.randomUUID();
		db.insert(actors)
			.values({
				id,
				uri: `https://fediscrobble.app/users/hash_${id}`,
				handle: `@hash_${id}@fediscrobble.app`,
				displayName: 'Hash Test',
				isLocal: true
			})
			.run();
		db.insert(localAccounts)
			.values({
				actorId: id,
				username: `hash_${id}`,
				instanceDomain: 'dmv.community',
				mastodonActorUri: `https://dmv.community/@hash_${id}`,
				accessToken: encryptSecret('tok_hash_test')
			})
			.run();

		const cookieJar = new Map<string, string>();
		const mockCookies = {
			get: (k: string) => cookieJar.get(k),
			delete: (k: string) => cookieJar.delete(k),
			set: (k: string, v: string) => cookieJar.set(k, v)
		} as unknown as Parameters<typeof getSessionUser>[0];
		await createSession(id, mockCookies, true);

		const [storedSession] = await db
			.select()
			.from(sessions)
			.where(eq(sessions.actorId, id))
			.limit(1);
		expect(storedSession).toBeTruthy();

		// Pasting the DB hash directly into fs_session must NOT authenticate
		const forgedJar = new Map<string, string>([[SESSION_COOKIE_NAME, storedSession.id]]);
		const forgedCookies = {
			get: (k: string) => forgedJar.get(k),
			delete: (k: string) => forgedJar.delete(k),
			set: (k: string, v: string) => forgedJar.set(k, v)
		} as unknown as Parameters<typeof getSessionUser>[0];
		expect(await getSessionUser(forgedCookies)).toBeNull();

		// Without ADMIN_HANDLES/ADMIN_USERNAMES or explicit SINGLE_USER_MODE=1, isInstanceAdmin must return false
		const prevSingle = process.env.SINGLE_USER_MODE;
		const prevHandles = process.env.ADMIN_HANDLES;
		const prevUsernames = process.env.ADMIN_USERNAMES;
		delete process.env.SINGLE_USER_MODE;
		delete process.env.ADMIN_HANDLES;
		delete process.env.ADMIN_USERNAMES;
		try {
			expect(await isInstanceAdmin(id, `hash_${id}`, `@hash_${id}@fediscrobble.app`)).toBe(false);
		} finally {
			if (prevSingle !== undefined) process.env.SINGLE_USER_MODE = prevSingle;
			if (prevHandles !== undefined) process.env.ADMIN_HANDLES = prevHandles;
			if (prevUsernames !== undefined) process.env.ADMIN_USERNAMES = prevUsernames;
		}
	});
});

describe('landing ?/login form action and OAuth callback recovery', () => {
	function makeMockCookies(initial?: Record<string, string>) {
		const jar = new Map<string, string>(Object.entries(initial ?? {}));
		const setCalls: Array<{ name: string; value: string; opts?: Record<string, unknown> }> = [];
		const deleteCalls: Array<{ name: string; opts?: Record<string, unknown> }> = [];
		const cookies = {
			get: (name: string) => jar.get(name),
			set: (name: string, value: string, opts?: Record<string, unknown>) => {
				jar.set(name, value);
				setCalls.push({ name, value, opts });
			},
			delete: (name: string, opts?: Record<string, unknown>) => {
				jar.delete(name);
				deleteCalls.push({ name, opts });
			}
		};
		return { jar, setCalls, deleteCalls, cookies };
	}

	it('returns fail(400) with preserved handle for empty, malformed, and disallowed handles', async () => {
		const { cookies } = makeMockCookies();

		// Empty handle
		const emptyForm = new FormData();
		emptyForm.set('handle', '   ');
		const emptyRes = (await landingActions.login({
			request: new Request('https://fediscrobble.app/?/login', {
				method: 'POST',
				body: emptyForm
			}),
			url: new URL('https://fediscrobble.app/?/login'),
			cookies
		} as unknown as Parameters<typeof landingActions.login>[0])) as {
			status: number;
			data: { error: string; handle: string };
		};
		expect(emptyRes.status).toBe(400);
		expect(emptyRes.data.error).toMatch(/enter your Fediverse handle/i);
		expect(emptyRes.data.handle).toBe('');

		// Malformed handle
		const badForm = new FormData();
		badForm.set('handle', 'not-a-valid-handle');
		const badRes = (await landingActions.login({
			request: new Request('https://fediscrobble.app/?/login', {
				method: 'POST',
				body: badForm
			}),
			url: new URL('https://fediscrobble.app/?/login'),
			cookies
		} as unknown as Parameters<typeof landingActions.login>[0])) as {
			status: number;
			data: { error: string; handle: string };
		};
		expect(badRes.status).toBe(400);
		expect(badRes.data.error).toMatch(/Invalid Fediverse instance domain/i);
		expect(badRes.data.handle).toBe('not-a-valid-handle');

		// Disallowed instance
		const prevAllowed = process.env.ALLOWED_INSTANCES;
		process.env.ALLOWED_INSTANCES = 'dmv.community';
		try {
			const disallowedForm = new FormData();
			disallowedForm.set('handle', '@listener@other.example');
			const disallowedRes = (await landingActions.login({
				request: new Request('https://fediscrobble.app/?/login', {
					method: 'POST',
					body: disallowedForm
				}),
				url: new URL('https://fediscrobble.app/?/login'),
				cookies
			} as unknown as Parameters<typeof landingActions.login>[0])) as {
				status: number;
				data: { error: string; handle: string };
			};
			expect(disallowedRes.status).toBe(400);
			expect(disallowedRes.data.error).toMatch(/not enabled/i);
			expect(disallowedRes.data.handle).toBe('@listener@other.example');
		} finally {
			if (prevAllowed === undefined) delete process.env.ALLOWED_INSTANCES;
			else process.env.ALLOWED_INSTANCES = prevAllowed;
		}
	});

	it('returns fail(422) with preserved handle and friendly message when remote instance is unreachable', async () => {
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('connect ETIMEDOUT'));
		const { cookies } = makeMockCookies();

		try {
			const form = new FormData();
			form.set('handle', '@listener@unreachable.example');
			const res = (await landingActions.login({
				request: new Request('https://fediscrobble.app/?/login', {
					method: 'POST',
					body: form
				}),
				url: new URL('https://fediscrobble.app/?/login'),
				cookies
			} as unknown as Parameters<typeof landingActions.login>[0])) as {
				status: number;
				data: { error: string; handle: string };
			};

			expect(res.status).toBe(422);
			expect(res.data.error).toContain('Could not reach unreachable.example');
			expect(res.data.handle).toBe('@listener@unreachable.example');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('returns fail(422) with readable message when remote domain is not a Mastodon-compatible server', async () => {
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response('<html><body>Not Found</body></html>', { status: 404 }));
		const { cookies } = makeMockCookies();

		try {
			const form = new FormData();
			form.set('handle', '@listener@not-mastodon.example');
			const res = (await landingActions.login({
				request: new Request('https://fediscrobble.app/?/login', {
					method: 'POST',
					body: form
				}),
				url: new URL('https://fediscrobble.app/?/login'),
				cookies
			} as unknown as Parameters<typeof landingActions.login>[0])) as {
				status: number;
				data: { error: string; handle: string };
			};

			expect(res.status).toBe(422);
			expect(res.data.error).toContain('not-mastodon.example');
			expect(res.data.error).toMatch(/Mastodon-compatible/i);
			expect(res.data.error).not.toContain('<html>');
			expect(res.data.handle).toBe('@listener@not-mastodon.example');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('returns fail(422) with readable message when remote domain returns non-JSON 200 HTML', async () => {
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(
				new Response('<!DOCTYPE html><html><body>Homepage</body></html>', { status: 200 })
			);
		const { cookies } = makeMockCookies();

		try {
			const form = new FormData();
			form.set('handle', '@listener@html-only.example');
			const res = (await landingActions.login({
				request: new Request('https://fediscrobble.app/?/login', {
					method: 'POST',
					body: form
				}),
				url: new URL('https://fediscrobble.app/?/login'),
				cookies
			} as unknown as Parameters<typeof landingActions.login>[0])) as {
				status: number;
				data: { error: string; handle: string };
			};

			expect(res.status).toBe(422);
			expect(res.data.error).toContain('html-only.example');
			expect(res.data.error).toMatch(/valid Mastodon OAuth response/i);
			expect(res.data.handle).toBe('@listener@html-only.example');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('sets OAuth state cookie and redirects to remote authorize URL for a valid handle', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (u.includes('/.well-known/webfinger')) {
				return Promise.resolve(new Response('not found', { status: 404 }));
			}
			return Promise.resolve(
				new Response(JSON.stringify({ client_id: 'landing_cid', client_secret: 'landing_sec' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				})
			);
		});
		const { jar, setCalls, cookies } = makeMockCookies();

		try {
			const form = new FormData();
			form.set('handle', '@listener@valid-landing.example');
			let redirectedLocation = '';
			try {
				await landingActions.login({
					request: new Request('https://fediscrobble.app/?/login', {
						method: 'POST',
						body: form
					}),
					url: new URL('https://fediscrobble.app/?/login'),
					cookies
				} as unknown as Parameters<typeof landingActions.login>[0]);
			} catch (err) {
				const redir = err as { status?: number; location?: string };
				expect(redir.status).toBe(302);
				redirectedLocation = redir.location ?? '';
			}

			expect(redirectedLocation).toContain('https://valid-landing.example/oauth/authorize?');
			const authParams = new URL(redirectedLocation).searchParams;
			expect(authParams.get('client_id')).toBe('landing_cid');
			expect(authParams.get('scope')).toBe(OAUTH_SCOPES);
			const state = authParams.get('state') ?? '';
			expect(state.length).toBeGreaterThan(10);
			expect(jar.get(OAUTH_STATE_COOKIE_NAME)).toBe(state);
			expect(setCalls.find((c) => c.name === OAUTH_STATE_COOKIE_NAME)?.opts).toMatchObject({
				path: '/auth/callback',
				httpOnly: true,
				sameSite: 'lax',
				secure: true
			});
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('redirects recoverable OAuth callback errors to /#join with an httpOnly flash cookie and clears it once on load', async () => {
		// 1. Missing code/state
		{
			const { jar, setCalls, cookies } = makeMockCookies();
			await expect(
				callbackGet({
					url: new URL('https://fediscrobble.app/auth/callback'),
					cookies
				} as unknown as Parameters<typeof callbackGet>[0])
			).rejects.toMatchObject({ status: 302, location: '/#join' });

			expect(jar.get(AUTH_ERROR_COOKIE_NAME)).toMatch(/Missing OAuth code or state/i);
			expect(setCalls.find((c) => c.name === AUTH_ERROR_COOKIE_NAME)?.opts).toMatchObject({
				path: '/',
				httpOnly: true,
				sameSite: 'lax',
				secure: true,
				maxAge: 60
			});

			// First landing load reads and deletes the flash cookie
			const firstLoad = (await landingLoad({
				locals: { user: null },
				url: new URL('https://fediscrobble.app/'),
				cookies
			} as unknown as Parameters<typeof landingLoad>[0])) as { authError: string | null };
			expect(firstLoad.authError).toMatch(/Missing OAuth code or state/i);
			expect(jar.has(AUTH_ERROR_COOKIE_NAME)).toBe(false);

			// Reloading / clears the inline alert
			const secondLoad = (await landingLoad({
				locals: { user: null },
				url: new URL('https://fediscrobble.app/'),
				cookies
			} as unknown as Parameters<typeof landingLoad>[0])) as { authError: string | null };
			expect(secondLoad.authError).toBeNull();
		}

		// 2. Mismatched state cookie
		{
			const { jar, cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: 'cookie_state_1' });
			await expect(
				callbackGet({
					url: new URL('https://fediscrobble.app/auth/callback?code=abc&state=different_state'),
					cookies
				} as unknown as Parameters<typeof callbackGet>[0])
			).rejects.toMatchObject({ status: 302, location: '/#join' });
			expect(jar.get(AUTH_ERROR_COOKIE_NAME)).toMatch(/state mismatch/i);
		}

		// 3. Unknown or expired state
		{
			const { jar, cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: 'expired_state' });
			await expect(
				callbackGet({
					url: new URL('https://fediscrobble.app/auth/callback?code=abc&state=expired_state'),
					cookies
				} as unknown as Parameters<typeof callbackGet>[0])
			).rejects.toMatchObject({ status: 302, location: '/#join' });
			expect(jar.get(AUTH_ERROR_COOKIE_NAME)).toMatch(/Invalid or expired OAuth state/i);
		}

		// 4. Token exchange failure
		{
			const state = await createOAuthState(
				'tokenfail.example',
				'https://fediscrobble.app/auth/callback'
			);
			const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.endsWith('/api/v1/apps')) {
					return Promise.resolve(
						new Response(JSON.stringify({ client_id: 'tf_cid', client_secret: 'tf_sec' }), {
							status: 200
						})
					);
				}
				return Promise.resolve(new Response('bad gateway', { status: 502 }));
			});
			const { jar, cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });
			try {
				await expect(
					callbackGet({
						url: new URL(
							`https://fediscrobble.app/auth/callback?code=abc&state=${encodeURIComponent(state)}`
						),
						cookies
					} as unknown as Parameters<typeof callbackGet>[0])
				).rejects.toMatchObject({ status: 302, location: '/#join' });
				expect(jar.get(AUTH_ERROR_COOKIE_NAME)).toMatch(/token exchange failed/i);
			} finally {
				fetchMock.mockRestore();
			}
		}

		// 5. Credential verification failure
		{
			const state = await createOAuthState(
				'credfail.example',
				'https://fediscrobble.app/auth/callback'
			);
			const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.endsWith('/api/v1/apps')) {
					return Promise.resolve(
						new Response(JSON.stringify({ client_id: 'cf_cid', client_secret: 'cf_sec' }), {
							status: 200
						})
					);
				}
				if (url.endsWith('/oauth/token')) {
					return Promise.resolve(
						new Response(JSON.stringify({ access_token: 'cf_tok' }), { status: 200 })
					);
				}
				return Promise.resolve(new Response('unauthorized', { status: 401 }));
			});
			const { jar, cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });
			try {
				await expect(
					callbackGet({
						url: new URL(
							`https://fediscrobble.app/auth/callback?code=abc&state=${encodeURIComponent(state)}`
						),
						cookies
					} as unknown as Parameters<typeof callbackGet>[0])
				).rejects.toMatchObject({ status: 302, location: '/#join' });
				expect(jar.get(AUTH_ERROR_COOKIE_NAME)).toMatch(/Failed to verify account credentials/i);
			} finally {
				fetchMock.mockRestore();
			}
		}
	});

	it('includes read:search and drops read:follows in upfront OAUTH_SCOPES and resolves split-domain WebFinger', async () => {
		expect(OAUTH_SCOPES).toBe('read:accounts read:search write:statuses write:media');
		expect(OAUTH_SCOPES).not.toContain('read:follows');

		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					subject: 'acct:alice@example.org',
					links: [
						{
							rel: 'self',
							type: 'application/activity+json',
							href: 'https://social.example.org/users/alice'
						}
					]
				}),
				{ status: 200, headers: { 'Content-Type': 'application/jrd+json' } }
			)
		);
		try {
			expect(await resolveOAuthInstanceDomain('@alice@example.org')).toBe('social.example.org');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('matches Pixelfed single-segment actor URLs in isInstanceAdmin', async () => {
		const id = crypto.randomUUID();
		db.insert(actors)
			.values({
				id,
				uri: `https://fediscrobble.app/users/pix_${id}`,
				handle: `@pix_${id}@fediscrobble.app`,
				displayName: 'Pix Admin',
				isLocal: true
			})
			.run();
		db.insert(localAccounts)
			.values({
				actorId: id,
				username: `pix_${id}`,
				instanceDomain: 'pixelfed.example',
				mastodonActorUri: 'https://pixelfed.example/pixadmin',
				accessToken: encryptSecret('tok_pix')
			})
			.run();

		const prevHandles = process.env.ADMIN_HANDLES;
		process.env.ADMIN_HANDLES = '@pixadmin@pixelfed.example';
		try {
			expect(await isInstanceAdmin(id, `pix_${id}`, `@pix_${id}@fediscrobble.app`)).toBe(true);
		} finally {
			if (prevHandles === undefined) delete process.env.ADMIN_HANDLES;
			else process.env.ADMIN_HANDLES = prevHandles;
		}
	});
});
