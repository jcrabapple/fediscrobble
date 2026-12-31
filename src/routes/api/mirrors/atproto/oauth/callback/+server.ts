import { timingSafeEqual } from 'node:crypto';
import { redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import {
	encryptMirrorSecret,
	invalidateAtProtoSessionCache,
	resolveAtProtoIdentity
} from '#lib/server/atproto';
import {
	ATPROTO_OAUTH_COOKIE_NAME,
	discoverAtProtoOAuthServer,
	exchangeAtProtoOAuthCode,
	isAtProtoOAuthEnabled,
	parseAtProtoOAuthCookie
} from '#lib/server/atproto-oauth';
import { db } from '#lib/server/db';
import { mirrors } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/url';

function redirectWithError(message: string): never {
	const params = new URLSearchParams({
		tab: 'bridges',
		atproto_error: message
	});
	redirect(302, `/settings?${params.toString()}`);
}

export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	const cookieRaw = cookies.get(ATPROTO_OAUTH_COOKIE_NAME);
	cookies.delete(ATPROTO_OAUTH_COOKIE_NAME, { path: '/api/mirrors/atproto/oauth/callback' });

	if (!locals.user) {
		redirect(302, '/');
	}

	const state = url.searchParams.get('state');
	if (!state) {
		redirectWithError('Missing Bluesky authorization state.');
	}

	const payload = parseAtProtoOAuthCookie(cookieRaw);
	if (!payload) {
		redirectWithError('Bluesky authorization session expired — please try connecting again.');
	}

	if (!isAtProtoOAuthEnabled(getPublicOrigin(url.origin))) {
		redirectWithError(
			'ATProto OAuth requires a public HTTPS origin. Use the App Password fallback for local or HTTP servers.'
		);
	}

	const stateMatches =
		Buffer.byteLength(payload.state) === Buffer.byteLength(state) &&
		timingSafeEqual(Buffer.from(payload.state), Buffer.from(state));
	if (!stateMatches || payload.actorId !== locals.user.actor.id) {
		redirectWithError('Bluesky authorization state mismatch — please try connecting again.');
	}

	const oauthError = url.searchParams.get('error');
	if (oauthError) {
		if (oauthError === 'access_denied') {
			redirectWithError('Bluesky authorization was cancelled.');
		}
		const desc = url.searchParams.get('error_description')?.trim().slice(0, 200);
		redirectWithError(
			desc
				? `Bluesky authorization failed: ${desc}`
				: `Bluesky authorization failed (${oauthError.trim().slice(0, 100)}).`
		);
	}

	const code = url.searchParams.get('code');
	const callbackIss = url.searchParams.get('iss');
	if (!code) {
		redirectWithError('Missing Bluesky authorization code.');
	}

	let tokens: Awaited<ReturnType<typeof exchangeAtProtoOAuthCode>>;
	try {
		tokens = await exchangeAtProtoOAuthCode({
			code,
			codeVerifier: payload.codeVerifier,
			dpopKeyJwk: payload.dpopKeyJwk,
			tokenEndpoint: payload.tokenEndpoint,
			clientId: payload.clientId,
			redirectUri: payload.redirectUri,
			expectedIssuer: payload.issuer,
			callbackIss,
			dpopNonce: payload.dpopNonce
		});
	} catch (err) {
		redirectWithError(
			err instanceof Error ? err.message : 'Could not exchange Bluesky authorization code.'
		);
	}

	let finalDid = tokens.did;
	let finalHandle = payload.handle;
	let finalPdsUrl = payload.pdsUrl;

	if (tokens.did !== payload.did) {
		try {
			const resolved = await resolveAtProtoIdentity(tokens.did);
			const server = await discoverAtProtoOAuthServer(resolved.pdsUrl);
			if (server.issuer.replace(/\/+$/, '') !== payload.issuer.replace(/\/+$/, '')) {
				redirectWithError('Authorized Bluesky account does not match the authorization server.');
			}
			finalDid = resolved.did;
			finalHandle = resolved.handle;
			finalPdsUrl = resolved.pdsUrl;
		} catch (err) {
			if (err && typeof err === 'object' && 'status' in err) throw err;
			redirectWithError(
				err instanceof Error ? err.message : 'Could not verify authorized Bluesky identity.'
			);
		}
	}

	const [existing] = await db
		.select()
		.from(mirrors)
		.where(and(eq(mirrors.actorId, locals.user.actor.id), eq(mirrors.provider, 'atproto')))
		.limit(1);

	const wasLegacyAppPassword = Boolean(
		existing && existing.authMode !== 'oauth' && existing.credentialsEnc
	);
	const syncInbound = payload.syncInbound ?? existing?.syncInbound ?? true;
	const syncOutbound = payload.syncOutbound ?? existing?.syncOutbound ?? true;

	let oauthAccessTokenEnc: string;
	let oauthRefreshTokenEnc: string | null;
	let oauthDpopKeyEnc: string;
	try {
		oauthAccessTokenEnc = encryptMirrorSecret(tokens.accessToken);
		oauthRefreshTokenEnc = tokens.refreshToken ? encryptMirrorSecret(tokens.refreshToken) : null;
		oauthDpopKeyEnc = encryptMirrorSecret(payload.dpopKeyJwk);
	} catch (err) {
		redirectWithError(
			err instanceof Error ? err.message : 'Could not securely store Bluesky OAuth credentials.'
		);
	}

	await db
		.insert(mirrors)
		.values({
			actorId: locals.user.actor.id,
			provider: 'atproto',
			handle: finalHandle,
			did: finalDid,
			pdsUrl: finalPdsUrl,
			credentialsEnc: '',
			authMode: 'oauth',
			oauthAccessTokenEnc,
			oauthRefreshTokenEnc,
			oauthDpopKeyEnc,
			oauthIssuer: payload.issuer,
			oauthTokenEndpoint: payload.tokenEndpoint,
			oauthRevocationEndpoint: payload.revocationEndpoint,
			oauthTokenExpiresAt: tokens.expiresAt,
			oauthDpopNonce: tokens.dpopNonce || null,
			syncOutbound,
			syncInbound,
			enabled: true,
			lastError: null
		})
		.onConflictDoUpdate({
			target: [mirrors.actorId, mirrors.provider],
			set: {
				handle: finalHandle,
				did: finalDid,
				pdsUrl: finalPdsUrl,
				credentialsEnc: '',
				authMode: 'oauth',
				oauthAccessTokenEnc,
				oauthRefreshTokenEnc,
				oauthDpopKeyEnc,
				oauthIssuer: payload.issuer,
				oauthTokenEndpoint: payload.tokenEndpoint,
				oauthRevocationEndpoint: payload.revocationEndpoint,
				oauthTokenExpiresAt: tokens.expiresAt,
				oauthDpopNonce: tokens.dpopNonce || null,
				syncOutbound,
				syncInbound,
				enabled: true,
				lastError: null
			}
		});

	invalidateAtProtoSessionCache(locals.user.actor.id);

	redirect(302, `/settings?tab=bridges&atproto=${wasLegacyAppPassword ? 'upgraded' : 'connected'}`);
};
