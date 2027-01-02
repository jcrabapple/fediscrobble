import { createHash, randomBytes } from 'node:crypto';
import { text } from '@sveltejs/kit';
import { beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from 'drizzle-orm';
import { guardedFedifyHandle, mobileApiHandle, preFedifyHandle } from '../../hooks.server';
import { buildMobileActionHref } from '../mobile-auth';
import {
	MOBILE_CALLBACK_URI,
	consumeMobileAuthCode,
	createMobileAuthCode,
	hashScrobbleToken,
	isAllowedMobileRedirectUri,
	verifyPkceVerifier
} from './auth';
import { encryptSecret } from './crypto';
import { db } from './db';
import { actors, localAccounts, nowPlaying, releases, scrobbles, trackFeedback } from './db/schema';
import { POST as submitListens } from '../../routes/1/submit-listens/+server';
import { GET as validateToken } from '../../routes/1/validate-token/+server';
import { GET as getWellKnown } from '../../routes/.well-known/fediscrobble/+server';
import { GET as getMobileHome } from '../../routes/api/v1/mobile/home/+server';
import { POST as postMobileLogout } from '../../routes/api/v1/mobile/logout/+server';
import { POST as postMobileShareSpin } from '../../routes/api/v1/mobile/share-spin/+server';
import { POST as postMobileToken } from '../../routes/api/v1/mobile/token/+server';
import { PATCH as patchMobileScrobble } from '../../routes/api/v1/mobile/scrobbles/[id]/+server';
import { PATCH as patchMobileVisibility } from '../../routes/api/v1/mobile/visibility/+server';
import {
	actions as mobileAuthActions,
	load as loadMobileAuth
} from '../../routes/auth/mobile/+page.server';

const WEB_TOKEN = 'fs_mobile_test_web_token_001';
let mobileActorId: string;

function makePkcePair() {
	const verifier = randomBytes(48).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	return { verifier, challenge };
}

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/mobileuser',
			handle: '@mobileuser@fediscrobble.app',
			displayName: 'Mobile Tester',
			isLocal: true
		})
		.returning({ id: actors.id });

	mobileActorId = actor.id;
	await db.insert(localAccounts).values({
		actorId: mobileActorId,
		username: 'mobileuser',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@mobileuser',
		accessToken: encryptSecret('tok_mastodon_mobile'),
		scrobbleTokenHash: hashScrobbleToken(WEB_TOKEN),
		defaultVisibility: 'public'
	});
});

describe('Mobile PKCE pairing, device tokens, and REST API', () => {
	it('verifies PKCE S256 challenges, rejects wrong verifiers, and enforces one-time code replay', async () => {
		const { verifier, challenge } = makePkcePair();
		expect(verifyPkceVerifier(verifier, challenge)).toBe(true);
		expect(verifyPkceVerifier(`${verifier}tampered`, challenge)).toBe(false);

		const code = await createMobileAuthCode(mobileActorId, challenge, MOBILE_CALLBACK_URI);
		// Wrong verifier consumes nothing valid
		const badAttempt = await consumeMobileAuthCode(code, `${verifier}wrong`);
		expect(badAttempt).toBeNull();

		// Code was already deleted on first consumption attempt (anti-brute-force one-time use)
		const replayAfterFail = await consumeMobileAuthCode(code, verifier);
		expect(replayAfterFail).toBeNull();

		const freshCode = await createMobileAuthCode(mobileActorId, challenge, MOBILE_CALLBACK_URI);
		const validRes = await consumeMobileAuthCode(freshCode, verifier);
		expect(validRes).toEqual({
			actorId: mobileActorId,
			redirectUri: MOBILE_CALLBACK_URI
		});
		expect(await consumeMobileAuthCode(freshCode, verifier)).toBeNull();
	});

	it('allows RFC 8252 loopback redirect URIs for desktop PKCE sign-in and rejects unsafe targets', () => {
		expect(isAllowedMobileRedirectUri(MOBILE_CALLBACK_URI)).toBe(true);
		expect(isAllowedMobileRedirectUri('http://127.0.0.1:41234/callback')).toBe(true);
		expect(isAllowedMobileRedirectUri('http://127.0.0.1:1024/callback')).toBe(true);
		expect(isAllowedMobileRedirectUri('http://127.0.0.1:80/callback')).toBe(false);
		expect(isAllowedMobileRedirectUri('http://127.0.0.1:41234/other')).toBe(false);
		expect(isAllowedMobileRedirectUri('http://127.0.0.1:41234/callback?foo=1')).toBe(false);
		expect(isAllowedMobileRedirectUri('http://localhost:41234/callback')).toBe(false);
		expect(isAllowedMobileRedirectUri('https://evil.example/callback')).toBe(false);
		expect(isAllowedMobileRedirectUri('javascript:alert(1)')).toBe(false);
	});

	it('exchanges PKCE code for per-device token without clobbering web token and revokes cleanly on logout', async () => {
		const { verifier, challenge } = makePkcePair();
		const code = await createMobileAuthCode(mobileActorId, challenge, MOBILE_CALLBACK_URI);

		const tokenRes = await postMobileToken({
			request: new Request('https://fediscrobble.app/api/v1/mobile/token', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					code,
					code_verifier: verifier,
					device_name: 'Pixel 9'
				})
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/token')
		} as Parameters<typeof postMobileToken>[0]);

		expect(tokenRes.status).toBe(200);
		expect(tokenRes.headers.get('cache-control')).toBe('private, no-store');
		const tokenBody = (await tokenRes.json()) as {
			token: string;
			actor: { username: string; handle: string; default_visibility: string };
		};
		expect(tokenBody.token.startsWith('fs_')).toBe(true);
		expect(tokenBody.token).not.toBe(WEB_TOKEN);
		expect(tokenBody.actor.username).toBe('mobileuser');

		// Both web token and device token validate via /1/validate-token
		for (const tok of [WEB_TOKEN, tokenBody.token]) {
			const valRes = await validateToken({
				request: new Request('https://fediscrobble.app/1/validate-token', {
					headers: { Authorization: `Token ${tok}` }
				}),
				url: new URL('https://fediscrobble.app/1/validate-token')
			} as Parameters<typeof validateToken>[0]);
			expect(valRes.status).toBe(200);
			const valJson = (await valRes.json()) as { valid: boolean; user_name: string };
			expect(valJson.valid).toBe(true);
			expect(valJson.user_name).toBe('mobileuser');
		}

		// Logout revokes only the device token
		const logoutRes = await postMobileLogout({
			request: new Request('https://fediscrobble.app/api/v1/mobile/logout', {
				method: 'POST',
				headers: { Authorization: `Bearer ${tokenBody.token}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/logout')
		} as Parameters<typeof postMobileLogout>[0]);
		expect(logoutRes.status).toBe(200);

		const revokedVal = await validateToken({
			request: new Request('https://fediscrobble.app/1/validate-token', {
				headers: { Authorization: `Token ${tokenBody.token}` }
			}),
			url: new URL('https://fediscrobble.app/1/validate-token')
		} as Parameters<typeof validateToken>[0]);
		expect(revokedVal.status).toBe(401);

		// Existing web token still works untouched!
		const webStillWorks = await validateToken({
			request: new Request('https://fediscrobble.app/1/validate-token', {
				headers: { Authorization: `Token ${WEB_TOKEN}` }
			}),
			url: new URL('https://fediscrobble.app/1/validate-token')
		} as Parameters<typeof validateToken>[0]);
		expect(webStillWorks.status).toBe(200);
	});

	it('supports fediscrobble_visibility override, returns cover art & loved state in /home, updates visibility, and shares spins', async () => {
		const { verifier, challenge } = makePkcePair();
		const code = await createMobileAuthCode(mobileActorId, challenge, MOBILE_CALLBACK_URI);
		const tokenRes = await postMobileToken({
			request: new Request('https://fediscrobble.app/api/v1/mobile/token', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ code, code_verifier: verifier })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/token')
		} as Parameters<typeof postMobileToken>[0]);
		const { token } = (await tokenRes.json()) as { token: string };

		// Submit a followers-only playing_now and single scrobble while account defaultVisibility is public
		const npRes = await submitListens({
			request: new Request('https://fediscrobble.app/1/submit-listens', {
				method: 'POST',
				headers: {
					Authorization: `Token ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					listen_type: 'playing_now',
					payload: [
						{
							track_metadata: {
								artist_name: 'Private Mobile Artist',
								track_name: 'Private Now Spin',
								release_name: 'Secret Tape',
								additional_info: {
									fediscrobble_visibility: 'followers'
								}
							}
						}
					]
				})
			}),
			url: new URL('https://fediscrobble.app/1/submit-listens')
		} as Parameters<typeof submitListens>[0]);
		expect(npRes.status).toBe(200);

		const [storedNp] = await db
			.select()
			.from(nowPlaying)
			.where(eq(nowPlaying.actorId, mobileActorId))
			.limit(1);
		expect(storedNp.visibility).toBe('followers');

		const listenedAtSec = Math.floor(Date.now() / 1000) - 60;
		const singleRes = await submitListens({
			request: new Request('https://fediscrobble.app/1/submit-listens', {
				method: 'POST',
				headers: {
					Authorization: `Token ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					listen_type: 'single',
					payload: [
						{
							listened_at: listenedAtSec,
							track_metadata: {
								artist_name: 'Private Mobile Artist',
								track_name: 'Quiet Track',
								release_name: 'Quiet Album',
								additional_info: {
									submission_client: 'FediScrobble Android',
									fediscrobble_visibility: 'followers'
								}
							}
						}
					]
				})
			}),
			url: new URL('https://fediscrobble.app/1/submit-listens')
		} as Parameters<typeof submitListens>[0]);
		expect(singleRes.status).toBe(200);
		const singleJson = (await singleRes.json()) as { recording_msid: string };

		const [storedScrobble] = await db
			.select()
			.from(scrobbles)
			.where(eq(scrobbles.id, singleJson.recording_msid))
			.limit(1);
		expect(storedScrobble.visibility).toBe('followers');
		expect(storedScrobble.source).toBe('FediScrobble Android');

		// Attach cover URL to release and mark track loved so /mobile/home returns both
		if (storedScrobble.releaseId) {
			await db
				.update(releases)
				.set({ coverUrl: 'https://coverartarchive.org/release/test-cover/front.jpg' })
				.where(eq(releases.id, storedScrobble.releaseId));
		}
		await db.insert(trackFeedback).values({
			actorId: mobileActorId,
			releaseId: storedScrobble.releaseId,
			normalizedTrackKey: storedScrobble.normalizedTrackKey,
			trackName: storedScrobble.trackName,
			artistName: storedScrobble.artistName,
			albumName: storedScrobble.albumName,
			recordingMsid: storedScrobble.id,
			score: 1,
			visibility: 'followers'
		});

		const homeRes = await getMobileHome({
			request: new Request('https://fediscrobble.app/api/v1/mobile/home', {
				headers: { Authorization: `Bearer ${token}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/home')
		} as Parameters<typeof getMobileHome>[0]);
		expect(homeRes.status).toBe(200);
		expect(homeRes.headers.get('cache-control')).toBe('private, no-store');

		const homeJson = (await homeRes.json()) as {
			account: { username: string; total_scrobbles: number };
			now_playing: { track: string; visibility: string } | null;
			recent_spins: Array<{
				id: string;
				track: string;
				visibility: string;
				cover_url: string | null;
				loved: boolean;
			}>;
		};
		expect(homeJson.account.username).toBe('mobileuser');
		expect(homeJson.account.total_scrobbles).toBeGreaterThanOrEqual(1);
		expect(homeJson.now_playing).toMatchObject({
			track: 'Private Now Spin',
			visibility: 'followers'
		});
		const spin = homeJson.recent_spins.find((s) => s.id === storedScrobble.id);
		expect(spin).toMatchObject({
			track: 'Quiet Track',
			visibility: 'followers',
			cover_url: 'https://coverartarchive.org/release/test-cover/front.jpg',
			loved: true
		});

		// PATCH /api/v1/mobile/visibility auto-enables requireFollowApproval on followers
		const visRes = await patchMobileVisibility({
			request: new Request('https://fediscrobble.app/api/v1/mobile/visibility', {
				method: 'PATCH',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ visibility: 'followers' })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/visibility')
		} as Parameters<typeof patchMobileVisibility>[0]);
		expect(visRes.status).toBe(200);
		expect(await visRes.json()).toEqual({
			default_visibility: 'followers',
			require_follow_approval: true
		});

		// Share spin persists AP Note even with post_to_mastodon: false
		const shareRes = await postMobileShareSpin({
			request: new Request('https://fediscrobble.app/api/v1/mobile/share-spin', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					scrobble_id: storedScrobble.id,
					post_to_mastodon: false
				})
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/share-spin')
		} as Parameters<typeof postMobileShareSpin>[0]);
		expect(shareRes.status).toBe(200);
		const shareJson = (await shareRes.json()) as { noteUri: string; mastodonUrl: string | null };
		expect(shareJson.noteUri).toContain('/notes/');
		expect(shareJson.mastodonUrl).toBeNull();

		// /.well-known/fediscrobble exposes mobile endpoints
		const wkRes = await getWellKnown({
			url: new URL('https://fediscrobble.app/.well-known/fediscrobble')
		} as Parameters<typeof getWellKnown>[0]);
		const wkJson = (await wkRes.json()) as { mobile_auth: string; mobile_api: string };
		expect(wkJson.mobile_auth).toBe('https://fediscrobble.app/auth/mobile');
		expect(wkJson.mobile_api).toBe('https://fediscrobble.app/api/v1/mobile');

		// Silence unused import lint if any
		const [checkLatest] = await db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(and(eq(scrobbles.actorId, mobileActorId), eq(scrobbles.id, storedScrobble.id)))
			.orderBy(desc(scrobbles.listenedAt))
			.limit(1);
		expect(checkLatest.id).toBe(storedScrobble.id);
	});

	it('completes 1-tap /auth/mobile approval when session already exists', async () => {
		const { verifier, challenge } = makePkcePair();
		const state = 'mobile_state_123456';
		const [actorRow] = await db.select().from(actors).where(eq(actors.id, mobileActorId)).limit(1);
		const [accountRow] = await db
			.select()
			.from(localAccounts)
			.where(eq(localAccounts.actorId, mobileActorId))
			.limit(1);

		const loadRes = loadMobileAuth({
			url: new URL(
				`https://fediscrobble.app/auth/mobile?code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&state=${state}&redirect_uri=${encodeURIComponent(MOBILE_CALLBACK_URI)}`
			),
			locals: {
				user: {
					actor: actorRow,
					account: accountRow
				}
			}
		} as Parameters<typeof loadMobileAuth>[0]);

		expect((loadRes as { signedInUser?: { username: string } | null }).signedInUser?.username).toBe(
			'mobileuser'
		);

		const form = new FormData();
		form.set('code_challenge', challenge);
		form.set('code_challenge_method', 'S256');
		form.set('state', state);
		form.set('redirect_uri', MOBILE_CALLBACK_URI);

		let redirectedLocation = '';
		try {
			await mobileAuthActions.approve({
				request: new Request('https://fediscrobble.app/auth/mobile?/approve', {
					method: 'POST',
					body: form
				}),
				locals: {
					user: {
						actor: actorRow,
						account: accountRow
					}
				}
			} as Parameters<typeof mobileAuthActions.approve>[0]);
		} catch (err) {
			const redir = err as { status?: number; location?: string };
			expect(redir.status).toBe(302);
			redirectedLocation = redir.location ?? '';
		}

		expect(redirectedLocation.startsWith(`${MOBILE_CALLBACK_URI}?`)).toBe(true);
		const callbackUrl = new URL(redirectedLocation);
		expect(callbackUrl.searchParams.get('state')).toBe(state);
		const code = callbackUrl.searchParams.get('code') ?? '';
		expect(code.length).toBeGreaterThan(10);

		const tokenRes = await postMobileToken({
			request: new Request('https://fediscrobble.app/api/v1/mobile/token', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ code, code_verifier: verifier, device_name: 'OneTap Phone' })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/token')
		} as Parameters<typeof postMobileToken>[0]);
		expect(tokenRes.status).toBe(200);
		const tokenJson = (await tokenRes.json()) as { token: string };
		expect(tokenJson.token.startsWith('fs_')).toBe(true);
	});

	it('preserves PKCE query params and switch flag in /auth/mobile action URLs and returns inline failure on invalid handle', async () => {
		const { challenge } = makePkcePair();
		const state = 'mobile_switch_state_12345';
		const params = {
			codeChallenge: challenge,
			codeChallengeMethod: 'S256' as const,
			state,
			redirectUri: MOBILE_CALLBACK_URI
		};
		const [actorRow] = await db.select().from(actors).where(eq(actors.id, mobileActorId)).limit(1);
		const [accountRow] = await db
			.select()
			.from(localAccounts)
			.where(eq(localAccounts.actorId, mobileActorId))
			.limit(1);

		const loginHref = buildMobileActionHref('login', params, { forceSwitch: true });
		expect(loginHref).toContain('?/login&');
		expect(loginHref).toContain(`code_challenge=${encodeURIComponent(challenge)}`);
		expect(loginHref).toContain('code_challenge_method=S256');
		expect(loginHref).toContain(`state=${encodeURIComponent(state)}`);
		expect(loginHref).toContain(`redirect_uri=${encodeURIComponent(MOBILE_CALLBACK_URI)}`);
		expect(loginHref).toContain('switch=1');

		const loginLoadRes = loadMobileAuth({
			url: new URL(`https://fediscrobble.app/auth/mobile${loginHref}`),
			locals: {
				user: {
					actor: actorRow,
					account: accountRow
				}
			}
		} as Parameters<typeof loadMobileAuth>[0]) as {
			params: typeof params;
			forceSwitch: boolean;
			signedInUser: unknown;
		};
		expect(loginLoadRes.params).toEqual(params);
		expect(loginLoadRes.forceSwitch).toBe(true);
		expect(loginLoadRes.signedInUser).toBeNull();

		const approveHref = buildMobileActionHref('approve', params);
		const approveLoadRes = loadMobileAuth({
			url: new URL(`https://fediscrobble.app/auth/mobile${approveHref}`),
			locals: {
				user: {
					actor: actorRow,
					account: accountRow
				}
			}
		} as Parameters<typeof loadMobileAuth>[0]) as {
			params: typeof params;
			forceSwitch: boolean;
			signedInUser: { username: string } | null;
		};
		expect(approveLoadRes.params).toEqual(params);
		expect(approveLoadRes.forceSwitch).toBe(false);
		expect(approveLoadRes.signedInUser?.username).toBe('mobileuser');

		const badForm = new FormData();
		badForm.set('code_challenge', challenge);
		badForm.set('code_challenge_method', 'S256');
		badForm.set('state', state);
		badForm.set('redirect_uri', MOBILE_CALLBACK_URI);
		badForm.set('handle', 'not-a-valid-handle');

		const loginFailRes = (await mobileAuthActions.login({
			request: new Request(`https://fediscrobble.app/auth/mobile${loginHref}`, {
				method: 'POST',
				body: badForm
			}),
			url: new URL(`https://fediscrobble.app/auth/mobile${loginHref}`),
			cookies: { set: () => {} }
		} as unknown as Parameters<typeof mobileAuthActions.login>[0])) as {
			status: number;
			data: { error: string; handle: string };
		};
		expect(loginFailRes.status).toBe(400);
		expect(loginFailRes.data.error).toMatch(/Invalid Fediverse instance domain/i);
		expect(loginFailRes.data.handle).toBe('not-a-valid-handle');
	});

	it('updates scrobble metadata via PATCH /api/v1/mobile/scrobbles/[id] with ownership, validation, and no-store headers', async () => {
		const { verifier, challenge } = makePkcePair();
		const code = await createMobileAuthCode(mobileActorId, challenge, MOBILE_CALLBACK_URI);
		const tokenRes = await postMobileToken({
			request: new Request('https://fediscrobble.app/api/v1/mobile/token', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ code, code_verifier: verifier, device_name: 'Edit Phone' })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/token')
		} as Parameters<typeof postMobileToken>[0]);
		const { token } = (await tokenRes.json()) as { token: string };

		// Create a second actor + account to verify 403 forbidden
		const [otherActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/otheredituser',
				handle: '@otheredituser@fediscrobble.app',
				displayName: 'Other User',
				isLocal: true
			})
			.returning({ id: actors.id });
		const otherToken = 'fs_mobile_other_edit_token_001';
		await db.insert(localAccounts).values({
			actorId: otherActor.id,
			username: 'otheredituser',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@otheredituser',
			accessToken: encryptSecret('tok_other'),
			scrobbleTokenHash: hashScrobbleToken(otherToken),
			defaultVisibility: 'public'
		});

		// Submit a scrobble owned by mobileuser
		const listenedAtSec = Math.floor(Date.now() / 1000) - 120;
		const singleRes = await submitListens({
			request: new Request('https://fediscrobble.app/1/submit-listens', {
				method: 'POST',
				headers: {
					Authorization: `Token ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					listen_type: 'single',
					payload: [
						{
							listened_at: listenedAtSec,
							track_metadata: {
								artist_name: 'Radiohead',
								track_name: 'Karma Police (2017 Remastered)',
								release_name: 'OK Computer OKNOTOK'
							}
						}
					]
				})
			}),
			url: new URL('https://fediscrobble.app/1/submit-listens')
		} as Parameters<typeof submitListens>[0]);
		expect(singleRes.status).toBe(200);
		const { recording_msid: scrobbleId } = (await singleRes.json()) as { recording_msid: string };

		// 1. Happy path edit
		const editRes = await patchMobileScrobble({
			params: { id: scrobbleId },
			request: new Request(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`, {
				method: 'PATCH',
				headers: {
					Authorization: `Token ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					track: 'Karma Police',
					artist: 'Radiohead',
					album: 'OK Computer'
				})
			}),
			url: new URL(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`)
		} as Parameters<typeof patchMobileScrobble>[0]);
		expect(editRes.status).toBe(200);
		expect(editRes.headers.get('cache-control')).toBe('private, no-store');
		const editJson = (await editRes.json()) as {
			id: string;
			track: string;
			artist: string;
			album: string | null;
			cover_url: string | null;
		};
		expect(editJson).toMatchObject({
			id: scrobbleId,
			track: 'Karma Police',
			artist: 'Radiohead',
			album: 'OK Computer'
		});

		const [updatedRow] = await db
			.select()
			.from(scrobbles)
			.where(eq(scrobbles.id, scrobbleId))
			.limit(1);
		expect(updatedRow.trackName).toBe('Karma Police');
		expect(updatedRow.artistName).toBe('Radiohead');
		expect(updatedRow.albumName).toBe('OK Computer');

		// 2. Clearing album returns album: null
		const clearAlbumRes = await patchMobileScrobble({
			params: { id: scrobbleId },
			request: new Request(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`, {
				method: 'PATCH',
				headers: {
					Authorization: `Token ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					track: 'Karma Police',
					artist: 'Radiohead',
					album: ''
				})
			}),
			url: new URL(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`)
		} as Parameters<typeof patchMobileScrobble>[0]);
		expect(clearAlbumRes.status).toBe(200);
		expect(clearAlbumRes.headers.get('cache-control')).toBe('private, no-store');
		const clearAlbumJson = (await clearAlbumRes.json()) as { album: string | null };
		expect(clearAlbumJson.album).toBeNull();

		// 3. 400 on blank track or >300 chars
		const blankTrackRes = await patchMobileScrobble({
			params: { id: scrobbleId },
			request: new Request(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`, {
				method: 'PATCH',
				headers: {
					Authorization: `Token ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ track: '   ', artist: 'Radiohead', album: '' })
			}),
			url: new URL(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`)
		} as Parameters<typeof patchMobileScrobble>[0]);
		expect(blankTrackRes.status).toBe(400);
		expect(blankTrackRes.headers.get('cache-control')).toBe('private, no-store');

		const tooLongRes = await patchMobileScrobble({
			params: { id: scrobbleId },
			request: new Request(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`, {
				method: 'PATCH',
				headers: {
					Authorization: `Token ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ track: 'A'.repeat(301), artist: 'Radiohead', album: '' })
			}),
			url: new URL(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`)
		} as Parameters<typeof patchMobileScrobble>[0]);
		expect(tooLongRes.status).toBe(400);
		expect(tooLongRes.headers.get('cache-control')).toBe('private, no-store');

		// 4. 403 for another actor's scrobble
		const forbiddenRes = await patchMobileScrobble({
			params: { id: scrobbleId },
			request: new Request(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`, {
				method: 'PATCH',
				headers: {
					Authorization: `Token ${otherToken}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ track: 'Hijack', artist: 'Other', album: '' })
			}),
			url: new URL(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`)
		} as Parameters<typeof patchMobileScrobble>[0]);
		expect(forbiddenRes.status).toBe(403);
		expect(forbiddenRes.headers.get('cache-control')).toBe('private, no-store');

		// 5. 404 for unknown scrobble ID
		const notFoundRes = await patchMobileScrobble({
			params: { id: 'nonexistent-scrobble-id' },
			request: new Request(
				'https://fediscrobble.app/api/v1/mobile/scrobbles/nonexistent-scrobble-id',
				{
					method: 'PATCH',
					headers: {
						Authorization: `Token ${token}`,
						'Content-Type': 'application/json'
					},
					body: JSON.stringify({ track: 'Karma Police', artist: 'Radiohead', album: '' })
				}
			),
			url: new URL('https://fediscrobble.app/api/v1/mobile/scrobbles/nonexistent-scrobble-id')
		} as Parameters<typeof patchMobileScrobble>[0]);
		expect(notFoundRes.status).toBe(404);
		expect(notFoundRes.headers.get('cache-control')).toBe('private, no-store');

		// 6. 401 when unauthenticated, with no-store cache headers
		let unauthStatus: number;
		let unauthCacheControl: string | null = null;
		try {
			const unauthRes = await patchMobileScrobble({
				params: { id: scrobbleId },
				request: new Request(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ track: 'Karma Police', artist: 'Radiohead', album: '' })
				}),
				url: new URL(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`)
			} as Parameters<typeof patchMobileScrobble>[0]);
			unauthStatus = unauthRes.status;
			unauthCacheControl = unauthRes.headers.get('cache-control');
		} catch (err) {
			unauthStatus = (err as { status?: number }).status ?? 0;
		}
		expect(unauthStatus).toBe(401);
		expect(unauthCacheControl).toBe('private, no-store');
	});

	it('returns JSON 401 with private, no-store on home, logout, visibility, and share-spin without Accept header', async () => {
		const routes: Array<{
			name: string;
			call: (headers: Record<string, string>) => Response | Promise<Response>;
		}> = [
			{
				name: 'GET /api/v1/mobile/home',
				call: (headers) =>
					getMobileHome({
						request: new Request('https://fediscrobble.app/api/v1/mobile/home', { headers }),
						url: new URL('https://fediscrobble.app/api/v1/mobile/home')
					} as Parameters<typeof getMobileHome>[0])
			},
			{
				name: 'POST /api/v1/mobile/logout',
				call: (headers) =>
					postMobileLogout({
						request: new Request('https://fediscrobble.app/api/v1/mobile/logout', {
							method: 'POST',
							headers
						}),
						url: new URL('https://fediscrobble.app/api/v1/mobile/logout')
					} as Parameters<typeof postMobileLogout>[0])
			},
			{
				name: 'PATCH /api/v1/mobile/visibility',
				call: (headers) =>
					patchMobileVisibility({
						request: new Request('https://fediscrobble.app/api/v1/mobile/visibility', {
							method: 'PATCH',
							headers: { 'Content-Type': 'application/json', ...headers },
							body: JSON.stringify({ visibility: 'public' })
						}),
						url: new URL('https://fediscrobble.app/api/v1/mobile/visibility')
					} as Parameters<typeof patchMobileVisibility>[0])
			},
			{
				name: 'POST /api/v1/mobile/share-spin',
				call: (headers) =>
					postMobileShareSpin({
						request: new Request('https://fediscrobble.app/api/v1/mobile/share-spin', {
							method: 'POST',
							headers: { 'Content-Type': 'application/json', ...headers },
							body: JSON.stringify({ use_now_playing: true })
						}),
						url: new URL('https://fediscrobble.app/api/v1/mobile/share-spin')
					} as Parameters<typeof postMobileShareSpin>[0])
			}
		];

		for (const route of routes) {
			for (const headers of [
				{} as Record<string, string>,
				{ Authorization: 'Bearer invalid_tok' }
			]) {
				const res = await route.call(headers);
				expect(res.status, `${route.name} status`).toBe(401);
				expect(res.headers.get('cache-control'), `${route.name} cache-control`).toBe(
					'private, no-store'
				);
				expect(res.headers.get('content-type'), `${route.name} content-type`).toContain(
					'application/json'
				);
				const body = (await res.json()) as { error?: string };
				expect(typeof body.error).toBe('string');
				expect(body.error!.length).toBeGreaterThan(0);
			}
		}
	});

	it('returns JSON errors with private, no-store on token, visibility, and share-spin error paths', async () => {
		const assertJsonError = async (res: Response, expectedStatus: number, label: string) => {
			expect(res.status, `${label} status`).toBe(expectedStatus);
			expect(res.headers.get('cache-control'), `${label} cache-control`).toBe('private, no-store');
			expect(res.headers.get('content-type'), `${label} content-type`).toContain(
				'application/json'
			);
			const jsonBody = (await res.json()) as { error?: unknown };
			expect(typeof jsonBody.error, `${label} error key`).toBe('string');
			expect((jsonBody.error as string).length, `${label} error message`).toBeGreaterThan(0);
		};

		// POST /api/v1/mobile/token {} -> 400 with no Accept header
		const tokenEmptyReq = new Request('https://fediscrobble.app/api/v1/mobile/token', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({})
		});
		expect(tokenEmptyReq.headers.get('accept')).toBeNull();
		const tokenEmptyRes = await postMobileToken({
			request: tokenEmptyReq,
			url: new URL('https://fediscrobble.app/api/v1/mobile/token')
		} as Parameters<typeof postMobileToken>[0]);
		await assertJsonError(tokenEmptyRes, 400, 'POST /token {}');

		// POST /api/v1/mobile/token bad code -> 401 with no Accept header
		const tokenBadReq = new Request('https://fediscrobble.app/api/v1/mobile/token', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				code: 'bad_mobile_code',
				code_verifier: 'bad_code_verifier_value'
			})
		});
		expect(tokenBadReq.headers.get('accept')).toBeNull();
		const tokenBadRes = await postMobileToken({
			request: tokenBadReq,
			url: new URL('https://fediscrobble.app/api/v1/mobile/token')
		} as Parameters<typeof postMobileToken>[0]);
		await assertJsonError(tokenBadRes, 401, 'POST /token bad code');

		// PATCH /api/v1/mobile/visibility bogus visibility -> 400
		const visBogusRes = await patchMobileVisibility({
			request: new Request('https://fediscrobble.app/api/v1/mobile/visibility', {
				method: 'PATCH',
				headers: {
					Authorization: `Bearer ${WEB_TOKEN}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ visibility: 'friends_of_friends' })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/visibility')
		} as Parameters<typeof patchMobileVisibility>[0]);
		await assertJsonError(visBogusRes, 400, 'PATCH /visibility bogus');

		// POST /api/v1/mobile/share-spin {} -> 400
		const shareEmptyRes = await postMobileShareSpin({
			request: new Request('https://fediscrobble.app/api/v1/mobile/share-spin', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${WEB_TOKEN}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({})
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/share-spin')
		} as Parameters<typeof postMobileShareSpin>[0]);
		await assertJsonError(shareEmptyRes, 400, 'POST /share-spin {}');

		// POST /api/v1/mobile/share-spin unknown scrobble_id -> 404
		const shareUnknownRes = await postMobileShareSpin({
			request: new Request('https://fediscrobble.app/api/v1/mobile/share-spin', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${WEB_TOKEN}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ scrobble_id: 'unknown-scrobble-id-999' })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/share-spin')
		} as Parameters<typeof postMobileShareSpin>[0]);
		await assertJsonError(shareUnknownRes, 404, 'POST /share-spin unknown id');
	});

	it('normalizes SvelteKit 405s and non-JSON 4xx under /api/v1/mobile/* with Cache-Control: private, no-store and JSON error shape', async () => {
		const cases = [
			{ method: 'GET', path: '/api/v1/mobile/scrobbles/does-not-exist', allow: 'PATCH' },
			{ method: 'GET', path: '/api/v1/mobile/token', allow: 'POST' },
			{ method: 'GET', path: '/api/v1/mobile/visibility', allow: 'PATCH' },
			{ method: 'OPTIONS', path: '/api/v1/mobile/home', allow: 'GET, HEAD' },
			{ method: 'POST', path: '/api/v1/mobile/home', allow: 'GET, HEAD' },
			{ method: 'POST', path: '/api/v1/mobile/scrobbles/abc', allow: 'PATCH' },
			{ method: 'DELETE', path: '/api/v1/mobile/scrobbles/abc', allow: 'PATCH' }
		];

		for (const c of cases) {
			const event = {
				request: new Request(`https://fediscrobble.app${c.path}`, { method: c.method }),
				url: new URL(`https://fediscrobble.app${c.path}`),
				locals: {} as App.Locals,
				cookies: { get: () => undefined } as never
			} as unknown as Parameters<typeof preFedifyHandle>[0]['event'];

			const res = await preFedifyHandle({
				event,
				resolve: async (ev) =>
					mobileApiHandle({
						event: ev,
						resolve: async (ev2) =>
							guardedFedifyHandle({
								event: ev2,
								resolve: () =>
									Promise.resolve(
										text(`${c.method} method not allowed`, {
											status: 405,
											headers: { allow: c.allow }
										})
									)
							})
					})
			});

			expect(res.status, `${c.method} ${c.path} status`).toBe(405);
			expect(res.headers.get('cache-control'), `${c.method} ${c.path} cache-control`).toBe(
				'private, no-store'
			);
			expect(res.headers.get('allow'), `${c.method} ${c.path} allow`).toBe(c.allow);
			expect(res.headers.get('content-type'), `${c.method} ${c.path} content-type`).toContain(
				'application/json'
			);
			expect(res.headers.get('x-content-type-options'), `${c.method} ${c.path} nosniff`).toBe(
				'nosniff'
			);
			const body = (await res.json()) as { error?: string };
			expect(body.error, `${c.method} ${c.path} error`).toBe(`${c.method} method not allowed`);
		}

		// HEAD 405 keeps null body while preserving headers
		const head405 = await mobileApiHandle({
			event: {
				request: new Request('https://fediscrobble.app/api/v1/mobile/token', { method: 'HEAD' }),
				url: new URL('https://fediscrobble.app/api/v1/mobile/token'),
				locals: {} as App.Locals,
				cookies: { get: () => undefined } as never
			} as unknown as Parameters<typeof mobileApiHandle>[0]['event'],
			resolve: () =>
				Promise.resolve(
					text('HEAD method not allowed', {
						status: 405,
						headers: { allow: 'POST' }
					})
				)
		});
		expect(head405.status).toBe(405);
		expect(head405.headers.get('cache-control')).toBe('private, no-store');
		expect(head405.headers.get('allow')).toBe('POST');
		expect(head405.headers.get('content-type')).toContain('application/json');
		expect(await head405.text()).toBe('');

		// HTML 404 on unknown /api/v1/mobile/* sub-path becomes JSON {error} + private, no-store
		const html404 = await mobileApiHandle({
			event: {
				request: new Request('https://fediscrobble.app/api/v1/mobile/unknown-route', {
					method: 'GET'
				}),
				url: new URL('https://fediscrobble.app/api/v1/mobile/unknown-route'),
				locals: {} as App.Locals,
				cookies: { get: () => undefined } as never
			} as unknown as Parameters<typeof mobileApiHandle>[0]['event'],
			resolve: () =>
				Promise.resolve(
					new Response('<html><body>Not Found</body></html>', {
						status: 404,
						headers: { 'Content-Type': 'text/html; charset=utf-8' }
					})
				)
		});
		expect(html404.status).toBe(404);
		expect(html404.headers.get('cache-control')).toBe('private, no-store');
		expect(html404.headers.get('content-type')).toContain('application/json');
		expect(await html404.json()).toEqual({ error: 'Not found' });

		// Existing 200 CSV export under /api/v1/mobile/export keeps text/csv + private, no-store untouched
		const csv200 = await mobileApiHandle({
			event: {
				request: new Request('https://fediscrobble.app/api/v1/mobile/export?format=csv', {
					method: 'GET'
				}),
				url: new URL('https://fediscrobble.app/api/v1/mobile/export?format=csv'),
				locals: {} as App.Locals,
				cookies: { get: () => undefined } as never
			} as unknown as Parameters<typeof mobileApiHandle>[0]['event'],
			resolve: () =>
				Promise.resolve(
					new Response('artist,track\n', {
						status: 200,
						headers: {
							'Content-Type': 'text/csv; charset=utf-8',
							'Cache-Control': 'private, no-store'
						}
					})
				)
		});
		expect(csv200.status).toBe(200);
		expect(csv200.headers.get('content-type')).toBe('text/csv; charset=utf-8');
		expect(csv200.headers.get('cache-control')).toBe('private, no-store');
		expect(await csv200.text()).toBe('artist,track\n');

		// Non-mobile paths are untouched by mobileApiHandle
		const nonMobile = await mobileApiHandle({
			event: {
				request: new Request('https://fediscrobble.app/users/nobody', { method: 'GET' }),
				url: new URL('https://fediscrobble.app/users/nobody'),
				locals: {} as App.Locals,
				cookies: { get: () => undefined } as never
			} as unknown as Parameters<typeof mobileApiHandle>[0]['event'],
			resolve: () =>
				Promise.resolve(
					new Response('<html>Not Found</html>', {
						status: 404,
						headers: { 'Content-Type': 'text/html' }
					})
				)
		});
		expect(nonMobile.status).toBe(404);
		expect(nonMobile.headers.get('cache-control')).toBeNull();
		expect(nonMobile.headers.get('content-type')).toBe('text/html');
	});

	it('supports mobile listens filters, home extended fields, and pending follow requests', async () => {
		const { GET: getMobileListens } = await import('../../routes/api/v1/mobile/listens/+server');
		const { GET: getMobileFriends } = await import('../../routes/api/v1/mobile/friends/+server');
		const { POST: postMobileFollowRequest, DELETE: deleteMobileFollowRequest } =
			await import('../../routes/api/v1/mobile/follows/requests/+server');
		const { apFollows } = await import('./db/schema');

		await db.insert(scrobbles).values({
			actorId: mobileActorId,
			trackName: 'Midnight Filter Song',
			artistName: 'Parity Band',
			albumName: 'Filter Album',
			albumArtist: 'Various Artists',
			mediaPlayer: 'Symfonium',
			normalizedTrackKey: 'parity band::midnight filter song',
			normalizedArtistKey: 'parity band',
			visibility: 'public',
			source: 'listenbrainz',
			listenedAt: new Date('2026-11-15T12:00:00Z')
		});

		const homeRes = await getMobileHome({
			request: new Request('https://fediscrobble.app/api/v1/mobile/home', {
				headers: { Authorization: `Token ${WEB_TOKEN}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/home')
		} as Parameters<typeof getMobileHome>[0]);
		expect(homeRes.status).toBe(200);
		const homeJson = (await homeRes.json()) as {
			recent_spins: Array<{ album_artist?: string | null; media_player?: string | null }>;
			active_obsession?: unknown;
		};
		expect(
			homeJson.recent_spins.some(
				(s) => s.album_artist === 'Various Artists' && s.media_player === 'Symfonium'
			)
		).toBe(true);
		expect('active_obsession' in homeJson).toBe(true);

		const listensRes = await getMobileListens({
			request: new Request(
				'https://fediscrobble.app/api/v1/mobile/listens?q=Midnight&media_player=Symfonium&min_ts=2026-11-01T00:00:00Z&max_ts=2026-12-01T00:00:00Z',
				{ headers: { Authorization: `Token ${WEB_TOKEN}` } }
			),
			url: new URL(
				'https://fediscrobble.app/api/v1/mobile/listens?q=Midnight&media_player=Symfonium&min_ts=2026-11-01T00:00:00Z&max_ts=2026-12-01T00:00:00Z'
			)
		} as Parameters<typeof getMobileListens>[0]);
		expect(listensRes.status).toBe(200);
		const listensJson = (await listensRes.json()) as {
			total: number;
			listens: Array<{ track: string; media_player?: string | null }>;
		};
		expect(listensJson.total).toBe(1);
		expect(listensJson.listens[0].track).toBe('Midnight Filter Song');
		expect(listensJson.listens[0].media_player).toBe('Symfonium');

		const [reqActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/mobreq',
				handle: '@mobreq@fediscrobble.app',
				displayName: 'Mobile Requester',
				isLocal: true
			})
			.returning();
		const [followRow] = await db
			.insert(apFollows)
			.values({
				followerActorId: reqActor.id,
				targetActorId: mobileActorId,
				state: 'pending'
			})
			.returning();

		const friendsRes = await getMobileFriends({
			request: new Request('https://fediscrobble.app/api/v1/mobile/friends', {
				headers: { Authorization: `Token ${WEB_TOKEN}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/friends')
		} as Parameters<typeof getMobileFriends>[0]);
		const friendsJson = (await friendsRes.json()) as {
			pending_requests: Array<{ followId: string }>;
			pending_requests_count: number;
		};
		expect(friendsJson.pending_requests_count).toBeGreaterThanOrEqual(1);
		expect(friendsJson.pending_requests.some((r) => r.followId === followRow.id)).toBe(true);

		const approveRes = await postMobileFollowRequest({
			request: new Request('https://fediscrobble.app/api/v1/mobile/follows/requests', {
				method: 'POST',
				headers: {
					Authorization: `Token ${WEB_TOKEN}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ follow_id: followRow.id })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/follows/requests')
		} as Parameters<typeof postMobileFollowRequest>[0]);
		expect(approveRes.status).toBe(200);

		const removeRes = await deleteMobileFollowRequest({
			request: new Request('https://fediscrobble.app/api/v1/mobile/follows/requests', {
				method: 'DELETE',
				headers: {
					Authorization: `Token ${WEB_TOKEN}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ follow_id: followRow.id })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/follows/requests')
		} as Parameters<typeof deleteMobileFollowRequest>[0]);
		expect(removeRes.status).toBe(200);
	});
});
