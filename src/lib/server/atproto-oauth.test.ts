import { createHash, createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	deleteAtProtoPlayRecord,
	encryptMirrorSecret,
	mirrorScrobbleToAtProto,
	updateAtProtoPlayRecord
} from './atproto';
import {
	ATPROTO_OAUTH_COOKIE_NAME,
	ATPROTO_OAUTH_SCOPES,
	buildAtProtoClientMetadata,
	buildDpopProof,
	discoverAtProtoOAuthServer,
	generateDpopPrivateJwk,
	isAtProtoOAuthEnabled,
	parseAtProtoOAuthCookie,
	type AtProtoOAuthCookiePayload
} from './atproto-oauth';
import { decryptSecret, encryptSecret } from './crypto';
import { db } from './db';
import { actors, localAccounts, mirrors, scrobbles } from './db/schema';
import { GET as clientMetadataGet } from '../../routes/oauth-client-metadata.json/+server';
import {
	DELETE as deleteAtProtoRoute,
	GET as getAtProtoRoute,
	POST as saveAtProtoRoute
} from '../../routes/api/mirrors/atproto/+server';
import { POST as oauthStartPost } from '../../routes/api/mirrors/atproto/oauth/start/+server';
import { GET as oauthCallbackGet } from '../../routes/api/mirrors/atproto/oauth/callback/+server';

let oauthActorId: string;

function makeLocals(actorId: string): App.Locals {
	return {
		user: {
			actor: { id: actorId } as NonNullable<App.Locals['user']>['actor'],
			account: { actorId } as NonNullable<App.Locals['user']>['account']
		}
	};
}

function bodyToString(body: BodyInit | null | undefined): string {
	return typeof body === 'string' ? body : '';
}

function makeCookieJar(initial: Record<string, string> = {}) {
	const store = new Map<string, string>(Object.entries(initial));
	return {
		store,
		get: (name: string) => store.get(name),
		set: (name: string, value: string) => {
			store.set(name, value);
		},
		delete: (name: string) => {
			store.delete(name);
		}
	};
}

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/atoauth',
			handle: '@atoauth@fediscrobble.app',
			displayName: 'OAuth Bridge User',
			isLocal: true
		})
		.returning({ id: actors.id });

	oauthActorId = actor.id;
	await db.insert(localAccounts).values({
		actorId: oauthActorId,
		username: 'atoauth',
		instanceDomain: 'mastodon.social',
		mastodonActorUri: 'https://mastodon.social/@atoauth',
		accessToken: 'tok_atoauth'
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	delete process.env.PUBLIC_ORIGIN;
});

describe('ATProto OAuth 2.1 (PKCE + PAR + ES256 DPoP)', () => {
	it('serves dynamic /oauth-client-metadata.json on public HTTPS origins and disables on HTTP/localhost', async () => {
		expect(isAtProtoOAuthEnabled('https://fediscrobble.app')).toBe(true);
		expect(isAtProtoOAuthEnabled('http://fediscrobble.app')).toBe(false);
		expect(isAtProtoOAuthEnabled('https://localhost:5173')).toBe(false);
		expect(isAtProtoOAuthEnabled('https://127.0.0.1:5173')).toBe(false);

		process.env.PUBLIC_ORIGIN = 'https://music.example.org';
		const res = await clientMetadataGet({
			url: new URL('https://music.example.org/oauth-client-metadata.json')
		} as Parameters<typeof clientMetadataGet>[0]);
		expect(res.status).toBe(200);
		const meta = (await res.json()) as ReturnType<typeof buildAtProtoClientMetadata>;
		expect(meta.client_id).toBe('https://music.example.org/oauth-client-metadata.json');
		expect(meta.redirect_uris).toEqual([
			'https://music.example.org/api/mirrors/atproto/oauth/callback'
		]);
		expect(meta.dpop_bound_access_tokens).toBe(true);
		expect(meta.scope).toBe(ATPROTO_OAUTH_SCOPES);
		expect(meta.scope).toContain('atproto');
		expect(meta.scope).toContain('repo:fm.teal.feed.play');
		expect(meta.scope).toContain('repo:fm.teal.alpha.feed.play');
		expect(meta.scope).not.toContain('app.bsky.feed.post');

		process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
		const httpRes = await clientMetadataGet({
			url: new URL('http://localhost:5173/oauth-client-metadata.json')
		} as Parameters<typeof clientMetadataGet>[0]);
		expect(httpRes.status).toBe(404);
	});

	it('generates verifiable ES256 DPoP proofs without leaking private key material', () => {
		const privateJwk = generateDpopPrivateJwk();
		const token = 'oauth-access-token-123';
		const proof = buildDpopProof({
			privateJwkJson: privateJwk,
			method: 'POST',
			url: 'https://pds.example.com/xrpc/com.atproto.repo.createRecord?foo=bar#frag',
			nonce: 'nonce-abc',
			accessToken: token
		});

		const parts = proof.split('.');
		expect(parts).toHaveLength(3);

		const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
			typ: string;
			alg: string;
			jwk: JsonWebKey;
		};
		const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
			htm: string;
			htu: string;
			nonce: string;
			ath: string;
			jti: string;
			iat: number;
		};

		expect(header.typ).toBe('dpop+jwt');
		expect(header.alg).toBe('ES256');
		expect(header.jwk.kty).toBe('EC');
		expect(header.jwk.crv).toBe('P-256');
		expect(header.jwk.d).toBeUndefined();

		expect(payload.htm).toBe('POST');
		expect(payload.htu).toBe('https://pds.example.com/xrpc/com.atproto.repo.createRecord');
		expect(payload.nonce).toBe('nonce-abc');
		expect(payload.ath).toBe(createHash('sha256').update(token, 'ascii').digest('base64url'));

		const publicKey = createPublicKey({ key: header.jwk, format: 'jwk' });
		const valid = verify(
			'sha256',
			Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'),
			{ key: publicKey, dsaEncoding: 'ieee-p1363' },
			Buffer.from(parts[2], 'base64url')
		);
		expect(valid).toBe(true);
	});

	it('rejects private or non-HTTPS PDS and authorization server URLs during discovery', async () => {
		await expect(discoverAtProtoOAuthServer('http://127.0.0.1:3000')).rejects.toThrow();
		await expect(discoverAtProtoOAuthServer('http://pds.example.com')).rejects.toThrow();

		vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(JSON.stringify({ authorization_servers: ['https://127.0.0.1:8443'] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);
		await expect(discoverAtProtoOAuthServer('https://pds.example.com')).rejects.toThrow(
			/Private or loopback/
		);
	});

	it('runs full PAR start + callback upgrade from legacy App Password, clearing password and preserving sync prefs', async () => {
		process.env.PUBLIC_ORIGIN = 'https://fediscrobble.app';

		// Seed a legacy App Password bridge with specific sync prefs
		await db
			.insert(mirrors)
			.values({
				actorId: oauthActorId,
				provider: 'atproto',
				handle: 'alice.bsky.social',
				did: 'did:plc:alice1234',
				pdsUrl: 'https://pds.example.com',
				credentialsEnc: encryptMirrorSecret('legacy-app-pass'),
				authMode: 'app_password',
				syncInbound: false,
				syncOutbound: true,
				enabled: true
			})
			.onConflictDoUpdate({
				target: [mirrors.actorId, mirrors.provider],
				set: {
					credentialsEnc: encryptMirrorSecret('legacy-app-pass'),
					authMode: 'app_password',
					syncInbound: false,
					syncOutbound: true
				}
			});

		let parAttempts = 0;
		let capturedState = '';
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('resolveHandle')) {
				return Promise.resolve(
					new Response(JSON.stringify({ did: 'did:plc:alice1234' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			if (url.includes('plc.directory')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							alsoKnownAs: ['at://alice.bsky.social'],
							service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.example.com' }]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (url === 'https://pds.example.com/.well-known/oauth-protected-resource') {
				return Promise.resolve(
					new Response(JSON.stringify({ authorization_servers: ['https://bsky.social'] }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			if (url === 'https://bsky.social/.well-known/oauth-authorization-server') {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							issuer: 'https://bsky.social',
							authorization_endpoint: 'https://bsky.social/oauth/authorize',
							token_endpoint: 'https://bsky.social/oauth/token',
							pushed_authorization_request_endpoint: 'https://bsky.social/oauth/par',
							revocation_endpoint: 'https://bsky.social/oauth/revoke'
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (url === 'https://bsky.social/oauth/par') {
				parAttempts += 1;
				const params = new URLSearchParams(bodyToString(init?.body));
				capturedState = params.get('state') || '';
				expect(params.get('scope')).toBe(ATPROTO_OAUTH_SCOPES);
				expect(params.get('code_challenge_method')).toBe('S256');
				if (parAttempts === 1) {
					return Promise.resolve(
						new Response(JSON.stringify({ error: 'use_dpop_nonce' }), {
							status: 400,
							headers: {
								'Content-Type': 'application/json',
								'DPoP-Nonce': 'par-nonce-1'
							}
						})
					);
				}
				return Promise.resolve(
					new Response(
						JSON.stringify({ request_uri: 'urn:ietf:params:oauth:request_uri:req123' }),
						{
							status: 201,
							headers: {
								'Content-Type': 'application/json',
								'DPoP-Nonce': 'par-nonce-2'
							}
						}
					)
				);
			}
			if (url === 'https://bsky.social/oauth/token') {
				const params = new URLSearchParams(bodyToString(init?.body));
				expect(params.get('grant_type')).toBe('authorization_code');
				expect(params.get('code')).toBe('auth-code-xyz');
				return Promise.resolve(
					new Response(
						JSON.stringify({
							access_token: 'oauth-access-1',
							refresh_token: 'oauth-refresh-1',
							sub: 'did:plc:alice1234',
							expires_in: 3600,
							scope: ATPROTO_OAUTH_SCOPES
						}),
						{
							status: 200,
							headers: {
								'Content-Type': 'application/json',
								'DPoP-Nonce': 'token-nonce-1'
							}
						}
					)
				);
			}
			return Promise.resolve(new Response('Not found', { status: 404 }));
		});

		const cookies = makeCookieJar();
		const startRes = await oauthStartPost({
			locals: makeLocals(oauthActorId),
			url: new URL('https://fediscrobble.app/api/mirrors/atproto/oauth/start'),
			request: new Request('https://fediscrobble.app/api/mirrors/atproto/oauth/start', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ handle: 'alice.bsky.social' })
			}),
			cookies
		} as unknown as Parameters<typeof oauthStartPost>[0]);

		expect(startRes.status).toBe(200);
		expect(parAttempts).toBe(2);
		const startBody = (await startRes.json()) as { authorizeUrl: string };
		expect(startBody.authorizeUrl).toContain('https://bsky.social/oauth/authorize');
		expect(startBody.authorizeUrl).toContain('urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3Areq123');
		expect(cookies.store.get(ATPROTO_OAUTH_COOKIE_NAME)).toBeTruthy();

		// Callback with mismatched issuer must redirect with error
		const mismatchCookies = makeCookieJar({
			[ATPROTO_OAUTH_COOKIE_NAME]: cookies.store.get(ATPROTO_OAUTH_COOKIE_NAME)!
		});
		await expect(
			oauthCallbackGet({
				locals: makeLocals(oauthActorId),
				url: new URL(
					`https://fediscrobble.app/api/mirrors/atproto/oauth/callback?code=auth-code-xyz&state=${encodeURIComponent(capturedState)}&iss=https://evil.example`
				),
				cookies: mismatchCookies
			} as unknown as Parameters<typeof oauthCallbackGet>[0])
		).rejects.toMatchObject({
			status: 302,
			location: expect.stringContaining('atproto_error=') as string
		});

		// Valid callback upgrades legacy App Password bridge -> OAuth
		await expect(
			oauthCallbackGet({
				locals: makeLocals(oauthActorId),
				url: new URL(
					`https://fediscrobble.app/api/mirrors/atproto/oauth/callback?code=auth-code-xyz&state=${encodeURIComponent(capturedState)}&iss=${encodeURIComponent('https://bsky.social')}`
				),
				cookies
			} as unknown as Parameters<typeof oauthCallbackGet>[0])
		).rejects.toMatchObject({
			status: 302,
			location: '/settings?tab=bridges&atproto=upgraded'
		});

		expect(cookies.store.get(ATPROTO_OAUTH_COOKIE_NAME)).toBeUndefined();

		const [row] = await db.select().from(mirrors).where(eq(mirrors.actorId, oauthActorId)).limit(1);
		expect(row.authMode).toBe('oauth');
		expect(row.credentialsEnc).toBe('');
		expect(row.syncInbound).toBe(false);
		expect(row.syncOutbound).toBe(true);
		expect(decryptSecret(row.oauthAccessTokenEnc!)).toBe('oauth-access-1');
		expect(decryptSecret(row.oauthRefreshTokenEnc!)).toBe('oauth-refresh-1');
		expect(row.oauthIssuer).toBe('https://bsky.social');
		expect(row.oauthRevocationEndpoint).toBe('https://bsky.social/oauth/revoke');

		// GET /api/mirrors/atproto must never leak tokens or DPoP keys
		const getRes = await getAtProtoRoute({
			locals: makeLocals(oauthActorId)
		} as unknown as Parameters<typeof getAtProtoRoute>[0]);
		const getJson = (await getRes.json()) as { mirror: Record<string, unknown> };
		expect(getJson.mirror.authMode).toBe('oauth');
		expect(getJson.mirror.hasOAuthSession).toBe(true);
		expect(getJson.mirror.hasAppPassword).toBe(false);
		expect(JSON.stringify(getJson)).not.toContain('oauth-access-1');
		expect(JSON.stringify(getJson)).not.toContain('oauth-refresh-1');

		// Updating sync prefs via POST /api/mirrors/atproto works without an App Password when OAuth is active
		const prefRes = await saveAtProtoRoute({
			locals: makeLocals(oauthActorId),
			request: new Request('https://fediscrobble.app/api/mirrors/atproto', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					handle: 'alice.bsky.social',
					syncInbound: true,
					syncOutbound: true,
					enabled: true
				})
			})
		} as unknown as Parameters<typeof saveAtProtoRoute>[0]);
		expect(prefRes.status).toBe(200);
		const prefJson = (await prefRes.json()) as {
			mirror: { authMode: string; syncInbound: boolean };
		};
		expect(prefJson.mirror.authMode).toBe('oauth');
		expect(prefJson.mirror.syncInbound).toBe(true);

		expect(fetchMock).toHaveBeenCalled();
	});

	it('uses DPoP OAuth for outbound createRecord, putRecord, and deleteRecord with nonce retry and auto-refresh', async () => {
		process.env.PUBLIC_ORIGIN = 'https://fediscrobble.app';

		const [scrobbleRow] = await db
			.insert(scrobbles)
			.values({
				actorId: oauthActorId,
				trackName: 'Jigsaw Falling Into Place',
				artistName: 'Radiohead',
				albumName: 'In Rainbows',
				normalizedTrackKey: 'radiohead::jigsaw falling into place',
				visibility: 'public',
				source: 'listenbrainz',
				listenedAt: new Date('2026-12-09T12:00:00Z')
			})
			.returning({ id: scrobbles.id });

		let createAttempts = 0;
		let refreshCalls = 0;
		let putCalls = 0;
		let deleteCalls = 0;
		let revokeCalls = 0;

		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const headers = new Headers(init?.headers);

			if (url.endsWith('/xrpc/com.atproto.repo.createRecord')) {
				createAttempts += 1;
				expect(headers.get('dpop')).toBeTruthy();
				if (createAttempts === 1) {
					// Simulate DPoP nonce challenge
					return Promise.resolve(
						new Response(JSON.stringify({ error: 'use_dpop_nonce' }), {
							status: 401,
							headers: {
								'Content-Type': 'application/json',
								'WWW-Authenticate': 'DPoP error="use_dpop_nonce"',
								'DPoP-Nonce': 'pds-nonce-1'
							}
						})
					);
				}
				if (createAttempts === 2) {
					// Simulate expired OAuth access token after nonce retry
					expect(headers.get('authorization')).toBe('DPoP oauth-access-1');
					return Promise.resolve(
						new Response(JSON.stringify({ error: 'ExpiredToken' }), {
							status: 400,
							headers: { 'Content-Type': 'application/json' }
						})
					);
				}
				// Third attempt uses refreshed token
				expect(headers.get('authorization')).toBe('DPoP oauth-access-2');
				return Promise.resolve(
					new Response(JSON.stringify({ uri: 'at://did:plc:alice1234/fm.teal.feed.play/rkey1' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json', 'DPoP-Nonce': 'pds-nonce-2' }
					})
				);
			}

			if (url === 'https://bsky.social/oauth/token') {
				refreshCalls += 1;
				const body = new URLSearchParams(bodyToString(init?.body));
				expect(body.get('grant_type')).toBe('refresh_token');
				expect(body.get('refresh_token')).toBe('oauth-refresh-1');
				return Promise.resolve(
					new Response(
						JSON.stringify({
							access_token: 'oauth-access-2',
							refresh_token: 'oauth-refresh-2',
							expires_in: 3600
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}

			if (url.endsWith('/xrpc/com.atproto.repo.putRecord')) {
				putCalls += 1;
				expect(headers.get('authorization')).toBe('DPoP oauth-access-2');
				expect(headers.get('dpop')).toBeTruthy();
				return Promise.resolve(
					new Response(JSON.stringify({ uri: 'at://did:plc:alice1234/fm.teal.feed.play/rkey1' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}

			if (url.endsWith('/xrpc/com.atproto.repo.deleteRecord')) {
				deleteCalls += 1;
				expect(headers.get('authorization')).toBe('DPoP oauth-access-2');
				expect(headers.get('dpop')).toBeTruthy();
				return Promise.resolve(
					new Response(JSON.stringify({}), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}

			if (url === 'https://bsky.social/oauth/revoke') {
				revokeCalls += 1;
				const body = new URLSearchParams(bodyToString(init?.body));
				expect(body.get('token')).toBe('oauth-refresh-2');
				return Promise.resolve(new Response(null, { status: 200 }));
			}

			return Promise.resolve(new Response('Not found', { status: 404 }));
		});

		await mirrorScrobbleToAtProto({
			scrobbleId: scrobbleRow.id,
			actorId: oauthActorId,
			trackName: 'Jigsaw Falling Into Place',
			artistName: 'Radiohead',
			albumName: 'In Rainbows',
			durationMs: 249_000,
			releaseMbid: null,
			recordingMbid: null,
			visibility: 'public',
			listenedAt: new Date('2026-12-09T12:00:00Z'),
			source: 'listenbrainz'
		});

		expect(createAttempts).toBe(3);
		expect(refreshCalls).toBe(1);

		// Verify rotated tokens persisted in DB
		const [updatedMirror] = await db
			.select()
			.from(mirrors)
			.where(eq(mirrors.actorId, oauthActorId))
			.limit(1);
		expect(decryptSecret(updatedMirror.oauthAccessTokenEnc!)).toBe('oauth-access-2');
		expect(decryptSecret(updatedMirror.oauthRefreshTokenEnc!)).toBe('oauth-refresh-2');
		expect(updatedMirror.oauthDpopNonce).toBe('pds-nonce-2');
		expect(updatedMirror.lastError).toBeNull();

		// Update record via DPoP OAuth
		await updateAtProtoPlayRecord({
			scrobbleId: scrobbleRow.id,
			actorId: oauthActorId,
			trackName: 'Jigsaw Falling Into Place (Remastered)',
			artistName: 'Radiohead',
			albumName: 'In Rainbows',
			durationMs: 249_000,
			releaseMbid: null,
			recordingMbid: null,
			visibility: 'public',
			listenedAt: new Date('2026-12-09T12:00:00Z'),
			atprotoUri: 'at://did:plc:alice1234/fm.teal.feed.play/rkey1'
		});
		expect(putCalls).toBe(1);

		// Delete record via DPoP OAuth
		await deleteAtProtoPlayRecord(
			oauthActorId,
			'at://did:plc:alice1234/fm.teal.feed.play/rkey1',
			null
		);
		expect(deleteCalls).toBe(1);

		// Disconnect revokes OAuth token and clears DB row
		const delRes = await deleteAtProtoRoute({
			locals: makeLocals(oauthActorId),
			url: new URL('https://fediscrobble.app/api/mirrors/atproto')
		} as unknown as Parameters<typeof deleteAtProtoRoute>[0]);
		expect(delRes.status).toBe(200);
		expect(revokeCalls).toBe(1);

		const remaining = await db.select().from(mirrors).where(eq(mirrors.actorId, oauthActorId));
		expect(remaining).toHaveLength(0);
	});

	it('disables OAuth start gracefully on non-HTTPS instances', async () => {
		process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
		await expect(
			oauthStartPost({
				locals: makeLocals(oauthActorId),
				url: new URL('http://localhost:5173/api/mirrors/atproto/oauth/start'),
				request: new Request('http://localhost:5173/api/mirrors/atproto/oauth/start', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ handle: 'alice.bsky.social' })
				}),
				cookies: makeCookieJar()
			} as unknown as Parameters<typeof oauthStartPost>[0])
		).rejects.toMatchObject({ status: 503 });
	});

	it('coalesces concurrent OAuth token refreshes into a single refresh request', async () => {
		process.env.PUBLIC_ORIGIN = 'https://fediscrobble.app';
		const dpopKey = generateDpopPrivateJwk();

		await db
			.insert(mirrors)
			.values({
				actorId: oauthActorId,
				provider: 'atproto',
				handle: 'alice.bsky.social',
				did: 'did:plc:alice1234',
				pdsUrl: 'https://pds.example.com',
				credentialsEnc: '',
				authMode: 'oauth',
				oauthAccessTokenEnc: encryptMirrorSecret('expired-access'),
				oauthRefreshTokenEnc: encryptMirrorSecret('single-use-refresh-1'),
				oauthDpopKeyEnc: encryptMirrorSecret(dpopKey),
				oauthIssuer: 'https://bsky.social',
				oauthTokenEndpoint: 'https://bsky.social/oauth/token',
				oauthTokenExpiresAt: new Date(Date.now() - 60_000),
				syncOutbound: true,
				syncInbound: false,
				enabled: true
			})
			.onConflictDoUpdate({
				target: [mirrors.actorId, mirrors.provider],
				set: {
					authMode: 'oauth',
					credentialsEnc: '',
					oauthAccessTokenEnc: encryptMirrorSecret('expired-access'),
					oauthRefreshTokenEnc: encryptMirrorSecret('single-use-refresh-1'),
					oauthDpopKeyEnc: encryptMirrorSecret(dpopKey),
					oauthIssuer: 'https://bsky.social',
					oauthTokenEndpoint: 'https://bsky.social/oauth/token',
					oauthTokenExpiresAt: new Date(Date.now() - 60_000),
					syncOutbound: true,
					syncInbound: false,
					enabled: true
				}
			});

		const [scrobbleA, scrobbleB] = await db
			.insert(scrobbles)
			.values([
				{
					actorId: oauthActorId,
					trackName: 'Track One',
					artistName: 'Artist One',
					albumName: 'Album One',
					normalizedTrackKey: 'artist one::track one',
					visibility: 'public',
					source: 'listenbrainz',
					listenedAt: new Date('2026-12-10T12:00:00Z')
				},
				{
					actorId: oauthActorId,
					trackName: 'Track Two',
					artistName: 'Artist One',
					albumName: 'Album One',
					normalizedTrackKey: 'artist one::track two',
					visibility: 'public',
					source: 'listenbrainz',
					listenedAt: new Date('2026-12-10T12:05:00Z')
				}
			])
			.returning({ id: scrobbles.id });

		let refreshCalls = 0;
		const seenAuthHeaders: string[] = [];

		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const headers = new Headers(init?.headers);

			if (url === 'https://bsky.social/oauth/token') {
				refreshCalls += 1;
				return new Promise((resolve) => {
					setTimeout(() => {
						resolve(
							new Response(
								JSON.stringify({
									access_token: 'rotated-access-2',
									refresh_token: 'single-use-refresh-2',
									expires_in: 3600
								}),
								{ status: 200, headers: { 'Content-Type': 'application/json' } }
							)
						);
					}, 20);
				});
			}

			if (url.endsWith('/xrpc/com.atproto.repo.createRecord')) {
				seenAuthHeaders.push(headers.get('authorization') ?? '');
				return Promise.resolve(
					new Response(
						JSON.stringify({
							uri: `at://did:plc:alice1234/fm.teal.feed.play/r${seenAuthHeaders.length}`
						}),
						{
							status: 200,
							headers: { 'Content-Type': 'application/json' }
						}
					)
				);
			}

			return Promise.resolve(new Response('Not found', { status: 404 }));
		});

		await Promise.all([
			mirrorScrobbleToAtProto({
				scrobbleId: scrobbleA.id,
				actorId: oauthActorId,
				trackName: 'Track One',
				artistName: 'Artist One',
				albumName: 'Album One',
				durationMs: 180_000,
				releaseMbid: null,
				recordingMbid: null,
				visibility: 'public',
				listenedAt: new Date('2026-12-10T12:00:00Z'),
				source: 'listenbrainz'
			}),
			mirrorScrobbleToAtProto({
				scrobbleId: scrobbleB.id,
				actorId: oauthActorId,
				trackName: 'Track Two',
				artistName: 'Artist One',
				albumName: 'Album One',
				durationMs: 180_000,
				releaseMbid: null,
				recordingMbid: null,
				visibility: 'public',
				listenedAt: new Date('2026-12-10T12:05:00Z'),
				source: 'listenbrainz'
			})
		]);

		expect(refreshCalls).toBe(1);
		expect(seenAuthHeaders).toEqual(['DPoP rotated-access-2', 'DPoP rotated-access-2']);

		await db.delete(mirrors).where(eq(mirrors.actorId, oauthActorId));
	});

	it('ignores forged error params on callback when OAuth state cookie is missing or mismatched', async () => {
		await expect(
			oauthCallbackGet({
				locals: makeLocals(oauthActorId),
				url: new URL(
					'https://fediscrobble.app/api/mirrors/atproto/oauth/callback?error=server_error&error_description=phish&state=bad'
				),
				cookies: makeCookieJar()
			} as unknown as Parameters<typeof oauthCallbackGet>[0])
		).rejects.toMatchObject({
			status: 302,
			location: expect.not.stringContaining('phish') as string
		});

		await expect(
			oauthCallbackGet({
				locals: makeLocals(oauthActorId),
				url: new URL(
					'https://fediscrobble.app/api/mirrors/atproto/oauth/callback?error=access_denied&state=missing-cookie'
				),
				cookies: makeCookieJar()
			} as unknown as Parameters<typeof oauthCallbackGet>[0])
		).rejects.toMatchObject({
			status: 302,
			location: expect.stringContaining('session+expired') as string
		});
	});

	it('rejects plaintext JSON, malformed v1:, tampered, and non-public-HTTPS ATProto OAuth cookies', () => {
		const validPayload: AtProtoOAuthCookiePayload = {
			state: 'state-123',
			actorId: oauthActorId,
			handle: 'alice.bsky.social',
			did: 'did:plc:alice1234',
			pdsUrl: 'https://pds.example.com',
			issuer: 'https://bsky.social',
			tokenEndpoint: 'https://bsky.social/oauth/token',
			revocationEndpoint: 'https://bsky.social/oauth/revoke',
			codeVerifier: 'verifier-123',
			dpopKeyJwk: generateDpopPrivateJwk(),
			dpopNonce: 'nonce-1',
			redirectUri: 'https://fediscrobble.app/api/mirrors/atproto/oauth/callback',
			clientId: 'https://fediscrobble.app/oauth-client-metadata.json',
			createdAt: Date.now()
		};

		// Valid encrypted cookie parses cleanly
		const encrypted = encryptSecret(JSON.stringify(validPayload));
		expect(parseAtProtoOAuthCookie(encrypted)).toEqual(validPayload);

		// Valid encrypted cookie with null revocationEndpoint parses cleanly
		const encryptedNoRevoke = encryptSecret(
			JSON.stringify({ ...validPayload, revocationEndpoint: null })
		);
		expect(parseAtProtoOAuthCookie(encryptedNoRevoke)?.revocationEndpoint).toBeNull();

		// Plaintext JSON cookie is rejected
		expect(parseAtProtoOAuthCookie(JSON.stringify(validPayload))).toBeNull();

		// Malformed v1: strings are rejected
		expect(parseAtProtoOAuthCookie('v1:not-enough-parts')).toBeNull();
		expect(parseAtProtoOAuthCookie('v1:abcd:ef01:1234')).toBeNull();
		expect(
			parseAtProtoOAuthCookie('v1:00112233445566778899aabb:00112233445566778899aabbccddeeff:')
		).toBeNull();

		// Tampered ciphertext is rejected
		const parts = encrypted.split(':');
		const tamperedHex = (parts[3].startsWith('0') ? 'f' : '0') + parts[3].slice(1);
		expect(
			parseAtProtoOAuthCookie(`${parts[0]}:${parts[1]}:${parts[2]}:${tamperedHex}`)
		).toBeNull();

		// Non-HTTPS or private/loopback URLs in encrypted payloads are rejected
		const badUrls: Array<Partial<AtProtoOAuthCookiePayload>> = [
			{ pdsUrl: 'http://pds.example.com' },
			{ pdsUrl: 'https://127.0.0.1:8443' },
			{ issuer: 'http://bsky.social' },
			{ issuer: 'https://localhost:3000' },
			{ tokenEndpoint: 'http://bsky.social/oauth/token' },
			{ tokenEndpoint: 'https://169.254.169.254/latest/meta-data' },
			{ revocationEndpoint: 'http://bsky.social/oauth/revoke' },
			{ revocationEndpoint: 'https://10.0.0.1/revoke' }
		];
		for (const override of badUrls) {
			const badEncrypted = encryptSecret(JSON.stringify({ ...validPayload, ...override }));
			expect(parseAtProtoOAuthCookie(badEncrypted)).toBeNull();
		}

		// Fails closed when ENCRYPTION_KEY is missing in production
		const origNodeEnv = process.env.NODE_ENV;
		const origKey = process.env.ENCRYPTION_KEY;
		try {
			process.env.NODE_ENV = 'production';
			delete process.env.ENCRYPTION_KEY;
			expect(parseAtProtoOAuthCookie(encrypted)).toBeNull();
		} finally {
			process.env.NODE_ENV = origNodeEnv;
			if (origKey === undefined) delete process.env.ENCRYPTION_KEY;
			else process.env.ENCRYPTION_KEY = origKey;
		}
	});

	it('rejects plaintext ATProto cookie and enforces isAtProtoOAuthEnabled on callback before token exchange', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const payload: AtProtoOAuthCookiePayload = {
			state: 'forged-state',
			actorId: oauthActorId,
			handle: 'alice.bsky.social',
			did: 'did:plc:alice1234',
			pdsUrl: 'https://pds.example.com',
			issuer: 'https://bsky.social',
			tokenEndpoint: 'https://bsky.social/oauth/token',
			revocationEndpoint: null,
			codeVerifier: 'verifier-123',
			dpopKeyJwk: generateDpopPrivateJwk(),
			dpopNonce: '',
			redirectUri: 'https://fediscrobble.app/api/mirrors/atproto/oauth/callback',
			clientId: 'https://fediscrobble.app/oauth-client-metadata.json',
			createdAt: Date.now()
		};

		// Plaintext JSON cookie must redirect with session expired without calling fetch
		await expect(
			oauthCallbackGet({
				locals: makeLocals(oauthActorId),
				url: new URL(
					'https://fediscrobble.app/api/mirrors/atproto/oauth/callback?state=forged-state&code=TEST_CODE&iss=https%3A%2F%2Fbsky.social'
				),
				cookies: makeCookieJar({
					[ATPROTO_OAUTH_COOKIE_NAME]: JSON.stringify(payload)
				})
			} as unknown as Parameters<typeof oauthCallbackGet>[0])
		).rejects.toMatchObject({
			status: 302,
			location: expect.stringContaining('session+expired') as string
		});
		expect(fetchSpy).not.toHaveBeenCalled();

		// Valid encrypted cookie must still be rejected when ATProto OAuth is disabled for origin
		process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
		await expect(
			oauthCallbackGet({
				locals: makeLocals(oauthActorId),
				url: new URL(
					'http://localhost:5173/api/mirrors/atproto/oauth/callback?state=forged-state&code=TEST_CODE&iss=https%3A%2F%2Fbsky.social'
				),
				cookies: makeCookieJar({
					[ATPROTO_OAUTH_COOKIE_NAME]: encryptSecret(JSON.stringify(payload))
				})
			} as unknown as Parameters<typeof oauthCallbackGet>[0])
		).rejects.toMatchObject({
			status: 302,
			location: expect.stringContaining('atproto_error=') as string
		});
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('rejects authorization server metadata when scopes_supported omits atproto', async () => {
		const urlMod = await import('./url');
		const { discoverAtProtoOAuthServer } = await import('./atproto-oauth');
		const fetchSpy = vi
			.spyOn(urlMod, 'safePublicFetch')
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						resource: 'https://pds-scope.example',
						authorization_servers: ['https://as-scope.example']
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						issuer: 'https://as-scope.example',
						authorization_endpoint: 'https://as-scope.example/authorize',
						token_endpoint: 'https://as-scope.example/token',
						pushed_authorization_request_endpoint: 'https://as-scope.example/par',
						scopes_supported: ['openid', 'profile']
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);
		try {
			await expect(discoverAtProtoOAuthServer('https://pds-scope.example')).rejects.toThrow(
				/atproto scope/i
			);
		} finally {
			fetchSpy.mockRestore();
		}
	});
});
