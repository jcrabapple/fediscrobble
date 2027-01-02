import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { buildMobileActionHref } from '../mobile-auth';
import {
	AUTH_ERROR_COOKIE_NAME,
	MOBILE_CALLBACK_URI,
	OAUTH_STATE_COOKIE_NAME,
	createOAuthState
} from './auth';
import { db } from './db';
import { oauthStates } from './db/schema';
import { GET as callbackGet } from '../../routes/auth/callback/+server';
import {
	actions as mobileAuthActions,
	load as loadMobileAuth
} from '../../routes/auth/mobile/+page.server';

function makePkceChallenge(): string {
	const verifier = randomBytes(48).toString('base64url');
	return createHash('sha256').update(verifier).digest('base64url');
}

function makeMockCookies(initial?: Record<string, string>) {
	const jar = new Map<string, string>(Object.entries(initial ?? {}));
	const deleted: string[] = [];
	const cookies = {
		get: (name: string) => jar.get(name),
		set: (name: string, value: string) => {
			jar.set(name, value);
		},
		delete: (name: string) => {
			jar.delete(name);
			deleted.push(name);
		}
	};
	return { jar, deleted, cookies };
}

async function captureRedirect(fn: () => unknown): Promise<{
	status: number;
	location: string;
}> {
	try {
		await fn();
	} catch (err) {
		const redir = err as { status?: number; location?: string };
		if (typeof redir.status === 'number' && typeof redir.location === 'string') {
			return { status: redir.status, location: redir.location };
		}
		throw err;
	}
	throw new Error('Expected redirect to be thrown');
}

describe('Native OAuth callback RFC 6749 error redirects', () => {
	it('redirects to fediscrobble://auth/callback on Mastodon access_denied and consumes state row', async () => {
		const mobileState = 'android_state_access_denied_1';
		const state = await createOAuthState(
			'dmv.community',
			'https://fediscrobble.app/auth/callback',
			{
				redirectUri: MOBILE_CALLBACK_URI,
				codeChallenge: makePkceChallenge(),
				state: mobileState
			}
		);
		const { jar, deleted, cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });

		const redir = await captureRedirect(() =>
			callbackGet({
				url: new URL(
					`https://fediscrobble.app/auth/callback?error=access_denied&state=${encodeURIComponent(state)}`
				),
				cookies
			} as unknown as Parameters<typeof callbackGet>[0])
		);

		expect(redir.status).toBe(302);
		const target = new URL(redir.location);
		expect(`${target.protocol}//${target.host}${target.pathname}`).toBe(MOBILE_CALLBACK_URI);
		expect(target.searchParams.get('error')).toBe('access_denied');
		expect(target.searchParams.get('error_description')).toMatch(/cancelled/i);
		expect(target.searchParams.get('state')).toBe(mobileState);
		expect(deleted).toContain(OAUTH_STATE_COOKIE_NAME);
		expect(jar.has(AUTH_ERROR_COOKIE_NAME)).toBe(false);

		// State row must be consumed so it cannot be replayed
		const remaining = await db.select().from(oauthStates).where(eq(oauthStates.state, state));
		expect(remaining).toHaveLength(0);
	});

	it('recovers native context from query state when cookie is missing on access_denied', async () => {
		const mobileState = 'android_state_no_cookie_1';
		const state = await createOAuthState(
			'dmv.community',
			'https://fediscrobble.app/auth/callback',
			{
				redirectUri: MOBILE_CALLBACK_URI,
				codeChallenge: makePkceChallenge(),
				state: mobileState
			}
		);
		const { cookies } = makeMockCookies();

		const redir = await captureRedirect(() =>
			callbackGet({
				url: new URL(
					`https://fediscrobble.app/auth/callback?error=access_denied&state=${encodeURIComponent(state)}`
				),
				cookies
			} as unknown as Parameters<typeof callbackGet>[0])
		);

		expect(redir.status).toBe(302);
		const target = new URL(redir.location);
		expect(target.searchParams.get('error')).toBe('access_denied');
		expect(target.searchParams.get('state')).toBe(mobileState);
	});

	it('recovers native context for loopback desktop clients on missing code, state mismatch, and expired state', async () => {
		const loopbackUri = 'http://127.0.0.1:41234/callback';

		// 1. Missing code (recovers via cookie state)
		{
			const mobileState = 'desktop_missing_code_1';
			const state = await createOAuthState(
				'dmv.community',
				'https://fediscrobble.app/auth/callback',
				{
					redirectUri: loopbackUri,
					codeChallenge: makePkceChallenge(),
					state: mobileState
				}
			);
			const { jar, cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });

			const redir = await captureRedirect(() =>
				callbackGet({
					url: new URL('https://fediscrobble.app/auth/callback'),
					cookies
				} as unknown as Parameters<typeof callbackGet>[0])
			);

			expect(redir.status).toBe(302);
			const target = new URL(redir.location);
			expect(`${target.origin}${target.pathname}`).toBe(loopbackUri);
			expect(target.searchParams.get('error')).toBe('invalid_request');
			expect(target.searchParams.get('state')).toBe(mobileState);
			expect(jar.has(AUTH_ERROR_COOKIE_NAME)).toBe(false);
		}

		// 2. State mismatch
		{
			const mobileState = 'desktop_mismatch_1';
			const cookieState = await createOAuthState(
				'dmv.community',
				'https://fediscrobble.app/auth/callback',
				{
					redirectUri: loopbackUri,
					codeChallenge: makePkceChallenge(),
					state: mobileState
				}
			);
			const { cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: cookieState });

			const redir = await captureRedirect(() =>
				callbackGet({
					url: new URL('https://fediscrobble.app/auth/callback?code=abc&state=wrong_state'),
					cookies
				} as unknown as Parameters<typeof callbackGet>[0])
			);

			expect(redir.status).toBe(302);
			const target = new URL(redir.location);
			expect(`${target.origin}${target.pathname}`).toBe(loopbackUri);
			expect(target.searchParams.get('error')).toBe('invalid_request');
			expect(target.searchParams.get('error_description')).toMatch(/state mismatch/i);
			expect(target.searchParams.get('state')).toBe(mobileState);

			const remaining = await db
				.select()
				.from(oauthStates)
				.where(eq(oauthStates.state, cookieState));
			expect(remaining).toHaveLength(0);
		}

		// 3. Expired OAuth state row
		{
			const mobileState = 'desktop_expired_1';
			const expiredState = `expired_${randomBytes(12).toString('hex')}`;
			await db.insert(oauthStates).values({
				state: expiredState,
				instanceDomain: 'dmv.community',
				redirectUri: 'https://fediscrobble.app/auth/callback',
				mobileRedirectUri: loopbackUri,
				mobileCodeChallenge: makePkceChallenge(),
				mobileState,
				expiresAt: new Date(Date.now() - 60_000)
			});
			const { cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: expiredState });

			const redir = await captureRedirect(() =>
				callbackGet({
					url: new URL(
						`https://fediscrobble.app/auth/callback?code=abc&state=${encodeURIComponent(expiredState)}`
					),
					cookies
				} as unknown as Parameters<typeof callbackGet>[0])
			);

			expect(redir.status).toBe(302);
			const target = new URL(redir.location);
			expect(`${target.origin}${target.pathname}`).toBe(loopbackUri);
			expect(target.searchParams.get('error')).toBe('invalid_request');
			expect(target.searchParams.get('error_description')).toMatch(/expired/i);
			expect(target.searchParams.get('state')).toBe(mobileState);

			const remaining = await db
				.select()
				.from(oauthStates)
				.where(eq(oauthStates.state, expiredState));
			expect(remaining).toHaveLength(0);
		}
	});

	it('routes post-state failures (disallowed instance, app registration, token exchange, verify_credentials, actor URL mismatch) to native callback URI', async () => {
		// 1. Disallowed instance
		{
			const prevAllowed = process.env.ALLOWED_INSTANCES;
			process.env.ALLOWED_INSTANCES = 'dmv.community';
			const mobileState = 'native_disallowed_1';
			const state = await createOAuthState(
				'blocked.example',
				'https://fediscrobble.app/auth/callback',
				{
					redirectUri: MOBILE_CALLBACK_URI,
					codeChallenge: makePkceChallenge(),
					state: mobileState
				}
			);
			const { cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });
			try {
				const redir = await captureRedirect(() =>
					callbackGet({
						url: new URL(
							`https://fediscrobble.app/auth/callback?code=abc&state=${encodeURIComponent(state)}`
						),
						cookies
					} as unknown as Parameters<typeof callbackGet>[0])
				);
				expect(redir.status).toBe(302);
				const target = new URL(redir.location);
				expect(target.searchParams.get('error')).toBe('access_denied');
				expect(target.searchParams.get('state')).toBe(mobileState);
				expect(target.searchParams.get('error_description')).not.toContain('blocked.example');
			} finally {
				if (prevAllowed === undefined) delete process.env.ALLOWED_INSTANCES;
				else process.env.ALLOWED_INSTANCES = prevAllowed;
			}
		}

		// 2. App registration failure
		{
			const mobileState = 'native_appreg_1';
			const state = await createOAuthState(
				'appfail.example',
				'https://fediscrobble.app/auth/callback',
				{
					redirectUri: MOBILE_CALLBACK_URI,
					codeChallenge: makePkceChallenge(),
					state: mobileState
				}
			);
			const fetchMock = vi
				.spyOn(globalThis, 'fetch')
				.mockRejectedValue(new Error('ECONNREFUSED 10.0.0.5:443'));
			const { cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });
			try {
				const redir = await captureRedirect(() =>
					callbackGet({
						url: new URL(
							`https://fediscrobble.app/auth/callback?code=abc&state=${encodeURIComponent(state)}`
						),
						cookies
					} as unknown as Parameters<typeof callbackGet>[0])
				);
				expect(redir.status).toBe(302);
				const target = new URL(redir.location);
				expect(target.searchParams.get('error')).toBe('temporarily_unavailable');
				expect(target.searchParams.get('state')).toBe(mobileState);
				expect(target.searchParams.get('error_description')).not.toContain('10.0.0.5');
			} finally {
				fetchMock.mockRestore();
			}
		}

		// 3. Token exchange failure (502)
		{
			const mobileState = 'native_token_502';
			const state = await createOAuthState(
				'tokfail-native.example',
				'https://fediscrobble.app/auth/callback',
				{
					redirectUri: MOBILE_CALLBACK_URI,
					codeChallenge: makePkceChallenge(),
					state: mobileState
				}
			);
			const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.endsWith('/api/v1/apps')) {
					return Promise.resolve(
						new Response(JSON.stringify({ client_id: 'cid', client_secret: 'csec' }), {
							status: 200
						})
					);
				}
				return Promise.resolve(new Response('bad gateway', { status: 502 }));
			});
			const { cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });
			try {
				const redir = await captureRedirect(() =>
					callbackGet({
						url: new URL(
							`https://fediscrobble.app/auth/callback?code=abc&state=${encodeURIComponent(state)}`
						),
						cookies
					} as unknown as Parameters<typeof callbackGet>[0])
				);
				expect(redir.status).toBe(302);
				const target = new URL(redir.location);
				expect(target.searchParams.get('error')).toBe('temporarily_unavailable');
				expect(target.searchParams.get('error_description')).toMatch(/token exchange failed/i);
				expect(target.searchParams.get('state')).toBe(mobileState);
			} finally {
				fetchMock.mockRestore();
			}
		}

		// 4. Credential verification failure (401)
		{
			const mobileState = 'native_cred_401';
			const state = await createOAuthState(
				'credfail-native.example',
				'https://fediscrobble.app/auth/callback',
				{
					redirectUri: MOBILE_CALLBACK_URI,
					codeChallenge: makePkceChallenge(),
					state: mobileState
				}
			);
			const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.endsWith('/api/v1/apps')) {
					return Promise.resolve(
						new Response(JSON.stringify({ client_id: 'cid', client_secret: 'csec' }), {
							status: 200
						})
					);
				}
				if (url.endsWith('/oauth/token')) {
					return Promise.resolve(
						new Response(JSON.stringify({ access_token: 'tok_secret_123' }), { status: 200 })
					);
				}
				return Promise.resolve(new Response('unauthorized', { status: 401 }));
			});
			const { cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });
			try {
				const redir = await captureRedirect(() =>
					callbackGet({
						url: new URL(
							`https://fediscrobble.app/auth/callback?code=abc&state=${encodeURIComponent(state)}`
						),
						cookies
					} as unknown as Parameters<typeof callbackGet>[0])
				);
				expect(redir.status).toBe(302);
				const target = new URL(redir.location);
				expect(target.searchParams.get('error')).toBe('server_error');
				expect(target.searchParams.get('error_description')).not.toContain('tok_secret_123');
				expect(target.searchParams.get('state')).toBe(mobileState);
			} finally {
				fetchMock.mockRestore();
			}
		}

		// 5. Actor URL hostname mismatch routes through failCallback with server_error instead of 403
		{
			const mobileState = 'native_actor_mismatch';
			const state = await createOAuthState(
				'spoof-native.example',
				'https://fediscrobble.app/auth/callback',
				{
					redirectUri: MOBILE_CALLBACK_URI,
					codeChallenge: makePkceChallenge(),
					state: mobileState
				}
			);
			const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.endsWith('/api/v1/apps')) {
					return Promise.resolve(
						new Response(JSON.stringify({ client_id: 'cid', client_secret: 'csec' }), {
							status: 200
						})
					);
				}
				if (url.endsWith('/oauth/token')) {
					return Promise.resolve(
						new Response(JSON.stringify({ access_token: 'tok_spoof' }), { status: 200 })
					);
				}
				return Promise.resolve(
					new Response(
						JSON.stringify({
							id: '42',
							username: 'victim',
							url: 'https://dmv.community/@victim'
						}),
						{ status: 200 }
					)
				);
			});
			const { cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });
			try {
				const redir = await captureRedirect(() =>
					callbackGet({
						url: new URL(
							`https://fediscrobble.app/auth/callback?code=abc&state=${encodeURIComponent(state)}`
						),
						cookies
					} as unknown as Parameters<typeof callbackGet>[0])
				);
				expect(redir.status).toBe(302);
				const target = new URL(redir.location);
				expect(`${target.protocol}//${target.host}${target.pathname}`).toBe(MOBILE_CALLBACK_URI);
				expect(target.searchParams.get('error')).toBe('server_error');
				expect(target.searchParams.get('error_description')).toMatch(/invalid profile URL/i);
				expect(target.searchParams.get('state')).toBe(mobileState);
			} finally {
				fetchMock.mockRestore();
			}
		}
	});

	it('falls back to /#join with fs_auth_error when stored mobileRedirectUri fails allowlist validation', async () => {
		const state = await createOAuthState(
			'dmv.community',
			'https://fediscrobble.app/auth/callback',
			{
				redirectUri: 'https://evil.example/callback',
				codeChallenge: makePkceChallenge(),
				state: 'evil_state_12345'
			}
		);
		const { jar, cookies } = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: state });

		const redir = await captureRedirect(() =>
			callbackGet({
				url: new URL(
					`https://fediscrobble.app/auth/callback?error=access_denied&state=${encodeURIComponent(state)}`
				),
				cookies
			} as unknown as Parameters<typeof callbackGet>[0])
		);

		expect(redir.status).toBe(302);
		expect(redir.location).toBe('/#join');
		expect(jar.get(AUTH_ERROR_COOKIE_NAME)).toMatch(/cancelled/i);
	});
});

describe('/auth/mobile cancel action and inline invalid-request recovery', () => {
	it('builds cancel action href preserving PKCE params and redirects to allowlisted native URI with access_denied', async () => {
		const challenge = makePkceChallenge();
		const state = 'mobile_cancel_state_12345';
		const params = {
			codeChallenge: challenge,
			codeChallengeMethod: 'S256' as const,
			state,
			redirectUri: MOBILE_CALLBACK_URI
		};

		const cancelHref = buildMobileActionHref('cancel', params);
		expect(cancelHref).toContain('?/cancel&');
		expect(cancelHref).toContain(`state=${encodeURIComponent(state)}`);

		for (const redirectUri of [MOBILE_CALLBACK_URI, 'http://127.0.0.1:45678/callback']) {
			const form = new FormData();
			form.set('redirect_uri', redirectUri);
			form.set('state', state);

			const redir = await captureRedirect(() =>
				mobileAuthActions.cancel({
					request: new Request('https://fediscrobble.app/auth/mobile?/cancel', {
						method: 'POST',
						body: form
					})
				} as unknown as Parameters<typeof mobileAuthActions.cancel>[0])
			);

			expect(redir.status).toBe(302);
			const target = new URL(redir.location);
			expect(redir.location.startsWith(`${redirectUri}?`)).toBe(true);
			expect(target.searchParams.get('error')).toBe('access_denied');
			expect(target.searchParams.get('error_description')).toMatch(/cancelled/i);
			expect(target.searchParams.get('state')).toBe(state);
		}
	});

	it('rejects unallowlisted redirect_uri in /auth/mobile?/cancel to prevent open redirects', async () => {
		for (const badUri of [
			'',
			'https://evil.example/callback',
			'javascript:alert(1)',
			'http://localhost:45678/callback'
		]) {
			const form = new FormData();
			form.set('redirect_uri', badUri);
			form.set('state', 'some_state_12345');

			const res = (await mobileAuthActions.cancel({
				request: new Request('https://fediscrobble.app/auth/mobile?/cancel', {
					method: 'POST',
					body: form
				})
			} as unknown as Parameters<typeof mobileAuthActions.cancel>[0])) as {
				status: number;
				data: { error: string };
			};

			expect(res.status).toBe(400);
			expect(res.data.error).toMatch(/Invalid mobile callback URI/i);
		}
	});

	it('supports invalid_request error_code on cancel recovery while clamping unknown codes to access_denied', async () => {
		const validForm = new FormData();
		validForm.set('redirect_uri', MOBILE_CALLBACK_URI);
		validForm.set('state', 'invalid_recovery_state');
		validForm.set('error_code', 'invalid_request');

		const invalidReqRedir = await captureRedirect(() =>
			mobileAuthActions.cancel({
				request: new Request('https://fediscrobble.app/auth/mobile?/cancel', {
					method: 'POST',
					body: validForm
				})
			} as unknown as Parameters<typeof mobileAuthActions.cancel>[0])
		);
		const invalidTarget = new URL(invalidReqRedir.location);
		expect(invalidTarget.searchParams.get('error')).toBe('invalid_request');
		expect(invalidTarget.searchParams.get('state')).toBe('invalid_recovery_state');

		const spoofedForm = new FormData();
		spoofedForm.set('redirect_uri', MOBILE_CALLBACK_URI);
		spoofedForm.set('error_code', 'arbitrary_injected_code');

		const clampedRedir = await captureRedirect(() =>
			mobileAuthActions.cancel({
				request: new Request('https://fediscrobble.app/auth/mobile?/cancel', {
					method: 'POST',
					body: spoofedForm
				})
			} as unknown as Parameters<typeof mobileAuthActions.cancel>[0])
		);
		const clampedTarget = new URL(clampedRedir.location);
		expect(clampedTarget.searchParams.get('error')).toBe('access_denied');
		expect(clampedTarget.searchParams.has('state')).toBe(false);
	});

	it('returns structured invalidRequest state from /auth/mobile load instead of throwing 400', () => {
		// Missing PKCE challenge, but allowlisted redirect_uri is present -> preserves Return to app
		const withReturn = loadMobileAuth({
			url: new URL(
				`https://fediscrobble.app/auth/mobile?redirect_uri=${encodeURIComponent(MOBILE_CALLBACK_URI)}&state=short`
			),
			locals: { user: null }
		} as Parameters<typeof loadMobileAuth>[0]) as {
			invalidRequest: {
				message: string;
				returnRedirectUri: string | null;
				state: string | null;
			} | null;
			params: unknown;
		};

		expect(withReturn.params).toBeNull();
		expect(withReturn.invalidRequest).not.toBeNull();
		expect(withReturn.invalidRequest?.returnRedirectUri).toBe(MOBILE_CALLBACK_URI);
		expect(withReturn.invalidRequest?.state).toBe('short');

		// Unallowlisted redirect_uri -> omits returnRedirectUri
		const withoutReturn = loadMobileAuth({
			url: new URL(
				'https://fediscrobble.app/auth/mobile?redirect_uri=https%3A%2F%2Fevil.example%2Fcb'
			),
			locals: { user: null }
		} as Parameters<typeof loadMobileAuth>[0]) as {
			invalidRequest: {
				message: string;
				returnRedirectUri: string | null;
				state: string | null;
			} | null;
			params: unknown;
		};

		expect(withoutReturn.params).toBeNull();
		expect(withoutReturn.invalidRequest).not.toBeNull();
		expect(withoutReturn.invalidRequest?.returnRedirectUri).toBeNull();
	});
});
