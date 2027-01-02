import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
	MOBILE_CALLBACK_URI,
	OAUTH_SCOPES,
	OAUTH_STATE_COOKIE_NAME,
	consumeOAuthState,
	hashScrobbleToken,
	prepareMastodonOAuthLogin
} from './auth';
import { encryptSecret } from './crypto';
import { db } from './db';
import { actors, apNotes, localAccounts, nowPlaying, releases, scrobbles } from './db/schema';
import { PRIVATE_NO_STORE, requireMobileAuth } from './mobile';
import { shareAccountSpin } from './share-spin';
import { updateAccountVisibility } from './visibility';
import { POST as webVisibilityPost } from '../../routes/api/settings/visibility/+server';
import { POST as webShareSpinPost } from '../../routes/api/share-spin/+server';
import { POST as mobileShareSpinPost } from '../../routes/api/v1/mobile/share-spin/+server';
import { POST as webLoginPost } from '../../routes/auth/login/+server';
import { actions as mobileAuthActions } from '../../routes/auth/mobile/+page.server';

const HELPER_TOKEN = 'fs_shared_helper_test_token_001';
let helperActorId: string;
let helperActorRow: typeof actors.$inferSelect;
let helperAccountRow: typeof localAccounts.$inferSelect;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/helperuser',
			handle: '@helperuser@fediscrobble.app',
			displayName: 'Helper Tester',
			isLocal: true
		})
		.returning();

	helperActorRow = actor;
	helperActorId = actor.id;

	const [account] = await db
		.insert(localAccounts)
		.values({
			actorId: helperActorId,
			username: 'helperuser',
			instanceDomain: 'dmv.community',
			mastodonActorUri: 'https://dmv.community/@helperuser',
			accessToken: encryptSecret('tok_mastodon_helper'),
			scrobbleTokenHash: hashScrobbleToken(HELPER_TOKEN),
			defaultVisibility: 'public',
			requireFollowApproval: false
		})
		.returning();

	helperAccountRow = account;
});

function makeWebLocals() {
	return {
		user: {
			actor: helperActorRow,
			account: {
				...helperAccountRow,
				accessToken: 'tok_mastodon_helper'
			}
		}
	};
}

describe('requireMobileAuth & PRIVATE_NO_STORE', () => {
	it('exports Cache-Control private, no-store header', () => {
		expect(PRIVATE_NO_STORE).toEqual({ 'Cache-Control': 'private, no-store' });
	});

	it('throws 401 on missing or invalid token and returns token, actor, and account on valid token', async () => {
		const url = new URL('https://fediscrobble.app/api/v1/mobile/home');

		await expect(requireMobileAuth(new Request(url), url)).rejects.toMatchObject({
			status: 401,
			body: { message: 'Missing authorization token' }
		});

		await expect(
			requireMobileAuth(
				new Request(url, { headers: { Authorization: 'Bearer fs_does_not_exist' } }),
				url
			)
		).rejects.toMatchObject({
			status: 401,
			body: { message: 'Invalid authorization token' }
		});

		const auth = await requireMobileAuth(
			new Request(url, { headers: { Authorization: `Bearer ${HELPER_TOKEN}` } }),
			url
		);
		expect(auth.token).toBe(HELPER_TOKEN);
		expect(auth.actor.id).toBe(helperActorId);
		expect(auth.account.username).toBe('helperuser');
	});
});

describe('shareAccountSpin & web/mobile share-spin adapters', () => {
	it('enforces auth, target validation, and 404 errors on web POST /api/share-spin', async () => {
		await expect(
			webShareSpinPost({
				locals: { user: null },
				request: new Request('https://fediscrobble.app/api/share-spin', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ useNowPlaying: true })
				})
			} as Parameters<typeof webShareSpinPost>[0])
		).rejects.toMatchObject({
			status: 401,
			body: { message: 'Authentication required' }
		});

		await expect(
			webShareSpinPost({
				locals: makeWebLocals(),
				request: new Request('https://fediscrobble.app/api/share-spin', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({})
				})
			} as Parameters<typeof webShareSpinPost>[0])
		).rejects.toMatchObject({
			status: 400,
			body: { message: 'Provide scrobbleId or useNowPlaying' }
		});

		const mobileMissingTargetRes = await mobileShareSpinPost({
			request: new Request('https://fediscrobble.app/api/v1/mobile/share-spin', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${HELPER_TOKEN}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({})
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/share-spin')
		} as Parameters<typeof mobileShareSpinPost>[0]);
		expect(mobileMissingTargetRes.status).toBe(400);
		expect(mobileMissingTargetRes.headers.get('cache-control')).toBe('private, no-store');
		expect(await mobileMissingTargetRes.json()).toEqual({
			error: 'Provide scrobble_id or use_now_playing'
		});

		await expect(
			shareAccountSpin({
				actorId: helperActorId,
				username: 'helperuser',
				instanceDomain: 'dmv.community',
				accessToken: 'tok_mastodon_helper',
				scrobbleId: 'missing-scrobble-id',
				missingTargetMessage: 'Provide scrobbleId or useNowPlaying'
			})
		).rejects.toMatchObject({
			status: 404,
			body: { message: 'Scrobble not found' }
		});

		await expect(
			shareAccountSpin({
				actorId: helperActorId,
				username: 'helperuser',
				instanceDomain: 'dmv.community',
				accessToken: 'tok_mastodon_helper',
				useNowPlaying: true,
				missingTargetMessage: 'Provide scrobbleId or useNowPlaying'
			})
		).rejects.toMatchObject({
			status: 404,
			body: { message: 'Nothing currently playing' }
		});
	});

	it('shares scrobbles via web route and preserves web vs mobile nowPlaying cover fallback behavior', async () => {
		const [release] = await db
			.insert(releases)
			.values({
				normalizedKey: 'helper artist::helper album',
				artistName: 'Helper Artist',
				albumName: 'Helper Album',
				coverUrl: 'https://coverartarchive.org/release/np-fallback/front.jpg'
			})
			.returning();

		const [scrobble] = await db
			.insert(scrobbles)
			.values({
				actorId: helperActorId,
				releaseId: release.id,
				trackName: 'Helper Track',
				artistName: 'Helper Artist',
				albumName: 'Helper Album',
				normalizedTrackKey: 'helper artist::helper track',
				listenedAt: new Date(),
				visibility: 'public',
				source: 'web'
			})
			.returning();

		const webScrobbleRes = await webShareSpinPost({
			locals: makeWebLocals(),
			request: new Request('https://fediscrobble.app/api/share-spin', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					scrobbleId: scrobble.id,
					comment: 'Great spin',
					postToMastodon: false
				})
			})
		} as Parameters<typeof webShareSpinPost>[0]);
		expect(webScrobbleRes.status).toBe(200);
		expect(webScrobbleRes.headers.get('cache-control')).toBeNull();
		const webScrobbleJson = (await webScrobbleRes.json()) as {
			noteUri: string;
			mastodonUrl: string | null;
		};
		expect(webScrobbleJson.noteUri).toContain('/notes/');
		expect(webScrobbleJson.mastodonUrl).toBeNull();

		await db.insert(nowPlaying).values({
			actorId: helperActorId,
			releaseId: release.id,
			trackName: 'Now Playing Track',
			artistName: 'Helper Artist',
			albumName: 'Helper Album',
			coverUrl: null,
			visibility: 'public',
			expiresAt: new Date(Date.now() + 5 * 60_000)
		});

		const webNpRes = await webShareSpinPost({
			locals: makeWebLocals(),
			request: new Request('https://fediscrobble.app/api/share-spin', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ useNowPlaying: true, postToMastodon: false })
			})
		} as Parameters<typeof webShareSpinPost>[0]);
		const webNpJson = (await webNpRes.json()) as { noteUri: string };
		const webNoteId = webNpJson.noteUri.split('/notes/')[1];
		const [webNote] = await db.select().from(apNotes).where(eq(apNotes.id, webNoteId)).limit(1);
		expect(webNote.attachmentUrl).toBeNull();

		const mobileNpRes = await mobileShareSpinPost({
			request: new Request('https://fediscrobble.app/api/v1/mobile/share-spin', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${HELPER_TOKEN}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ use_now_playing: true, post_to_mastodon: false })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/share-spin')
		} as Parameters<typeof mobileShareSpinPost>[0]);
		expect(mobileNpRes.headers.get('cache-control')).toBe('private, no-store');
		const mobileNpJson = (await mobileNpRes.json()) as { noteUri: string };
		const mobileNoteId = mobileNpJson.noteUri.split('/notes/')[1];
		const [mobileNote] = await db
			.select()
			.from(apNotes)
			.where(eq(apNotes.id, mobileNoteId))
			.limit(1);
		expect(mobileNote.attachmentUrl).toBe(
			'https://coverartarchive.org/release/np-fallback/front.jpg'
		);
	});
});

describe('updateAccountVisibility & web POST /api/settings/visibility', () => {
	it('enforces auth and validates visibility allowlist', async () => {
		await expect(
			webVisibilityPost({
				locals: { user: null },
				request: new Request('https://fediscrobble.app/api/settings/visibility', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ visibility: 'public' })
				})
			} as Parameters<typeof webVisibilityPost>[0])
		).rejects.toMatchObject({
			status: 401,
			body: { message: 'Authentication required' }
		});

		await expect(
			updateAccountVisibility({
				actorId: helperActorId,
				visibility: 'private',
				currentRequireFollowApproval: false
			})
		).rejects.toMatchObject({
			status: 400,
			body: { message: 'visibility must be public, unlisted, or followers' }
		});
	});

	it('forces requireFollowApproval on followers and returns camelCase JSON on web route', async () => {
		const followersRes = await webVisibilityPost({
			locals: makeWebLocals(),
			request: new Request('https://fediscrobble.app/api/settings/visibility', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ visibility: 'followers', requireFollowApproval: false })
			})
		} as Parameters<typeof webVisibilityPost>[0]);
		expect(followersRes.status).toBe(200);
		expect(await followersRes.json()).toEqual({
			defaultVisibility: 'followers',
			requireFollowApproval: true
		});

		const [afterFollowers] = await db
			.select()
			.from(localAccounts)
			.where(eq(localAccounts.actorId, helperActorId))
			.limit(1);
		expect(afterFollowers.defaultVisibility).toBe('followers');
		expect(afterFollowers.requireFollowApproval).toBe(true);

		const unlistedRes = await webVisibilityPost({
			locals: {
				user: {
					actor: helperActorRow,
					account: {
						...afterFollowers,
						accessToken: 'tok_mastodon_helper'
					}
				}
			},
			request: new Request('https://fediscrobble.app/api/settings/visibility', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ visibility: 'unlisted' })
			})
		} as Parameters<typeof webVisibilityPost>[0]);
		expect(await unlistedRes.json()).toEqual({
			defaultVisibility: 'unlisted',
			requireFollowApproval: true
		});

		const publicRes = await webVisibilityPost({
			locals: {
				user: {
					actor: helperActorRow,
					account: {
						...afterFollowers,
						accessToken: 'tok_mastodon_helper'
					}
				}
			},
			request: new Request('https://fediscrobble.app/api/settings/visibility', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ visibility: 'public', requireFollowApproval: false })
			})
		} as Parameters<typeof webVisibilityPost>[0]);
		expect(await publicRes.json()).toEqual({
			defaultVisibility: 'public',
			requireFollowApproval: false
		});
	});
});

describe('prepareMastodonOAuthLogin & web/mobile OAuth login adapters', () => {
	it('returns typed 400 and 422 errors and lets web call error() while mobile calls fail()', async () => {
		const invalid = await prepareMastodonOAuthLogin({
			rawHandle: 'not-a-domain',
			url: new URL('https://fediscrobble.app/auth/login')
		});
		expect(invalid.ok).toBe(false);
		if (!invalid.ok) {
			expect(invalid.status).toBe(400);
		}

		const badWebForm = new FormData();
		badWebForm.set('handle', 'not-a-domain');
		await expect(
			webLoginPost({
				request: new Request('https://fediscrobble.app/auth/login', {
					method: 'POST',
					body: badWebForm
				}),
				url: new URL('https://fediscrobble.app/auth/login')
			} as Parameters<typeof webLoginPost>[0])
		).rejects.toMatchObject({ status: 400 });

		const verifier = randomBytes(48).toString('base64url');
		const challenge = createHash('sha256').update(verifier).digest('base64url');
		const badMobileForm = new FormData();
		badMobileForm.set('code_challenge', challenge);
		badMobileForm.set('code_challenge_method', 'S256');
		badMobileForm.set('state', 'mobile_oauth_state_12345');
		badMobileForm.set('redirect_uri', MOBILE_CALLBACK_URI);
		badMobileForm.set('handle', 'not-a-domain');

		const mobileFailRes = await mobileAuthActions.login({
			request: new Request('https://fediscrobble.app/auth/mobile?/login', {
				method: 'POST',
				body: badMobileForm
			}),
			url: new URL('https://fediscrobble.app/auth/mobile'),
			cookies: { set: vi.fn() }
		} as unknown as Parameters<typeof mobileAuthActions.login>[0]);
		expect(mobileFailRes).toMatchObject({
			status: 400,
			data: { handle: 'not-a-domain' }
		});

		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response('upstream down', { status: 503 }));
		try {
			const upstreamErr = await prepareMastodonOAuthLogin({
				rawHandle: 'alice@unreachable.example',
				url: new URL('https://fediscrobble.app/auth/login')
			});
			expect(upstreamErr.ok).toBe(false);
			if (!upstreamErr.ok) {
				expect(upstreamErr.status).toBe(422);
			}
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('resolves dev-loopback origin, sets state cookie options, and persists mobile PKCE state', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (u.includes('/.well-known/webfinger')) {
				return Promise.resolve(new Response('not found', { status: 404 }));
			}
			return Promise.resolve(
				new Response(JSON.stringify({ client_id: 'cid_mobile_dev', client_secret: 'csec_dev' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				})
			);
		});
		const setCookie = vi.fn();

		try {
			const verifier = randomBytes(48).toString('base64url');
			const challenge = createHash('sha256').update(verifier).digest('base64url');
			const mobileForm = new FormData();
			mobileForm.set('code_challenge', challenge);
			mobileForm.set('code_challenge_method', 'S256');
			mobileForm.set('state', 'mobile_pkce_state_9999');
			mobileForm.set('redirect_uri', MOBILE_CALLBACK_URI);
			mobileForm.set('handle', '@listener@devtest.example');

			let redirectedLocation = '';
			try {
				await mobileAuthActions.login({
					request: new Request('http://localhost:5173/auth/mobile?/login', {
						method: 'POST',
						body: mobileForm
					}),
					url: new URL('http://localhost:5173/auth/mobile'),
					cookies: { set: setCookie }
				} as unknown as Parameters<typeof mobileAuthActions.login>[0]);
			} catch (err) {
				const redir = err as { status?: number; location?: string };
				expect(redir.status).toBe(302);
				redirectedLocation = redir.location ?? '';
			}

			const authUrl = new URL(redirectedLocation);
			expect(authUrl.origin).toBe('https://devtest.example');
			expect(authUrl.pathname).toBe('/oauth/authorize');
			expect(authUrl.searchParams.get('client_id')).toBe('cid_mobile_dev');
			expect(authUrl.searchParams.get('scope')).toBe(OAUTH_SCOPES);
			expect(authUrl.searchParams.get('redirect_uri')).toBe('http://localhost:5173/auth/callback');
			expect(authUrl.searchParams.get('response_type')).toBe('code');
			const state = authUrl.searchParams.get('state') ?? '';
			expect(state.length).toBeGreaterThan(10);

			expect(setCookie).toHaveBeenCalledWith(OAUTH_STATE_COOKIE_NAME, state, {
				path: '/auth/callback',
				httpOnly: true,
				sameSite: 'lax',
				secure: false,
				maxAge: 600
			});

			const consumedState = await consumeOAuthState(state);
			expect(consumedState).toMatchObject({
				instanceDomain: 'devtest.example',
				redirectUri: 'http://localhost:5173/auth/callback',
				mobileRedirectUri: MOBILE_CALLBACK_URI,
				mobileCodeChallenge: challenge,
				mobileState: 'mobile_pkce_state_9999'
			});
		} finally {
			fetchMock.mockRestore();
		}
	});
});
