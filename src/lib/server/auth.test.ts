import { describe, expect, it, vi } from 'vitest';
import {
	OAUTH_STATE_COOKIE_NAME,
	PROFILE_SYNC_TTL_MS,
	createOAuthState,
	createSession,
	generateScrobbleToken,
	getSessionUser,
	hashScrobbleToken,
	normalizeInstanceDomain,
	sanitizeUsername,
	syncLocalActorFromMastodon
} from './auth';
import { encryptSecret } from './crypto';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { eq } from 'drizzle-orm';
import { isPrivateHost } from './url';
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
		expect(isPrivateHost('0.0.0.1')).toBe(true);
		expect(isPrivateHost('localhost.')).toBe(true);
		expect(isPrivateHost('dmv.community')).toBe(false);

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
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(JSON.stringify({ client_id: 'cid_123', client_secret: 'csec_456' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);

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
			).rejects.toMatchObject({ status: 403 });
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('syncs stale display name and avatar from Mastodon verify_credentials', async () => {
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

		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(
				JSON.stringify({
					display_name: 'New Display Name',
					avatar: 'https://dmv.community/avatars/new.png'
				}),
				{ status: 200, headers: { 'Content-Type': 'application/json' } }
			)
		);

		try {
			const user = await getSessionUser(mockCookies);
			expect(user).not.toBeNull();
			expect(user!.actor.displayName).toBe('New Display Name');
			expect(user!.actor.avatarUrl).toBe('https://dmv.community/avatars/new.png');

			const [row] = await db.select().from(actors).where(eq(actors.id, id)).limit(1);
			expect(row.displayName).toBe('New Display Name');

			// Subsequent call within TTL does not re-fetch
			fetchMock.mockClear();
			const freshUser = await getSessionUser(mockCookies);
			expect(freshUser!.actor.displayName).toBe('New Display Name');
			expect(fetchMock).not.toHaveBeenCalled();

			// Explicit syncLocalActorFromMastodon updates even when fresh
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
		} finally {
			fetchMock.mockRestore();
		}
	});
});
