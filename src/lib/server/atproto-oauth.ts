import {
	createHash,
	createPrivateKey,
	generateKeyPairSync,
	randomBytes,
	sign,
	type JsonWebKey
} from 'node:crypto';
import { decryptStrictSecret, encryptSecret } from './crypto';
import { assertPublicHttpUrl, isPrivateHost, readBoundedJson, safePublicFetch } from './url';

export const ATPROTO_OAUTH_SCOPES = 'atproto repo:fm.teal.feed.play repo:fm.teal.alpha.feed.play';
export const ATPROTO_OAUTH_COOKIE_NAME = 'fs_atproto_oauth';
export const ATPROTO_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_OAUTH_TOKEN_TTL_MS = 55 * 60 * 1000;

export interface AtProtoClientMetadata {
	client_id: string;
	client_name: string;
	client_uri: string;
	redirect_uris: string[];
	scope: string;
	grant_types: string[];
	response_types: string[];
	token_endpoint_auth_method: 'none';
	application_type: 'web';
	dpop_bound_access_tokens: true;
}

export interface AtProtoOAuthServerMetadata {
	issuer: string;
	authorizationEndpoint: string;
	tokenEndpoint: string;
	parEndpoint: string;
	revocationEndpoint: string | null;
}

export interface AtProtoOAuthCookiePayload {
	state: string;
	actorId: string;
	handle: string;
	did: string;
	pdsUrl: string;
	issuer: string;
	tokenEndpoint: string;
	revocationEndpoint: string | null;
	codeVerifier: string;
	dpopKeyJwk: string;
	dpopNonce: string;
	redirectUri: string;
	clientId: string;
	syncInbound?: boolean;
	syncOutbound?: boolean;
	createdAt: number;
}

export interface AtProtoOAuthTokenResponse {
	did: string;
	accessToken: string;
	refreshToken: string;
	expiresAt: Date;
	dpopNonce: string;
	scope: string;
}

export function isAtProtoOAuthEnabled(origin: string): boolean {
	try {
		const parsed = new URL(origin.trim());
		if (parsed.protocol !== 'https:') return false;
		if (!parsed.hostname || isPrivateHost(parsed.hostname)) return false;
		return true;
	} catch {
		return false;
	}
}

export function assertPublicHttpsUrl(raw: string, label = 'URL'): URL {
	const parsed = assertPublicHttpUrl(raw, label);
	if (parsed.protocol !== 'https:') {
		throw new Error(`${label} must use https`);
	}
	return parsed;
}

export function buildAtProtoClientMetadata(origin: string): AtProtoClientMetadata {
	const cleanOrigin = assertPublicHttpsUrl(origin, 'public origin').origin;
	return {
		client_id: `${cleanOrigin}/oauth-client-metadata.json`,
		client_name: 'FediScrobble',
		client_uri: cleanOrigin,
		redirect_uris: [`${cleanOrigin}/api/mirrors/atproto/oauth/callback`],
		scope: ATPROTO_OAUTH_SCOPES,
		grant_types: ['authorization_code', 'refresh_token'],
		response_types: ['code'],
		token_endpoint_auth_method: 'none',
		application_type: 'web',
		dpop_bound_access_tokens: true
	};
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
	const codeVerifier = randomBytes(48).toString('base64url');
	const codeChallenge = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
	return { codeVerifier, codeChallenge };
}

export function generateDpopPrivateJwk(): string {
	const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
	const jwk = privateKey.export({ format: 'jwk' });
	return JSON.stringify(jwk);
}

function getDpopHtu(rawUrl: string): string {
	const parsed = new URL(rawUrl);
	return `${parsed.origin}${parsed.pathname}`;
}

export function buildDpopProof(params: {
	privateJwkJson: string;
	method: string;
	url: string;
	nonce?: string;
	accessToken?: string;
}): string {
	let parsedJwk: JsonWebKey;
	try {
		parsedJwk = JSON.parse(params.privateJwkJson) as JsonWebKey;
	} catch {
		throw new Error('Invalid DPoP private JWK');
	}

	if (
		parsedJwk.kty !== 'EC' ||
		parsedJwk.crv !== 'P-256' ||
		typeof parsedJwk.x !== 'string' ||
		typeof parsedJwk.y !== 'string' ||
		typeof parsedJwk.d !== 'string'
	) {
		throw new Error('DPoP private key must be an ES256 (P-256) EC JWK');
	}

	const publicJwk = {
		kty: 'EC',
		crv: 'P-256',
		x: parsedJwk.x,
		y: parsedJwk.y
	};

	const header = {
		typ: 'dpop+jwt',
		alg: 'ES256',
		jwk: publicJwk
	};

	const payload: Record<string, string | number> = {
		jti: randomBytes(16).toString('base64url'),
		htm: params.method.toUpperCase(),
		htu: getDpopHtu(params.url),
		iat: Math.floor(Date.now() / 1000)
	};

	if (params.nonce) {
		payload.nonce = params.nonce;
	}
	if (params.accessToken) {
		payload.ath = createHash('sha256').update(params.accessToken, 'ascii').digest('base64url');
	}

	const encodedHeader = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
	const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
	const signingInput = `${encodedHeader}.${encodedPayload}`;

	const privateKey = createPrivateKey({ key: parsedJwk, format: 'jwk' });
	const rawSig = sign('sha256', Buffer.from(signingInput, 'ascii'), {
		key: privateKey,
		dsaEncoding: 'ieee-p1363'
	});

	return `${signingInput}.${rawSig.toString('base64url')}`;
}

async function needsDpopNonceRetry(res: Response): Promise<boolean> {
	if (res.status !== 400 && res.status !== 401) return false;
	if (!res.headers.get('dpop-nonce')) return false;
	const wwwAuth = (res.headers.get('www-authenticate') || '').toLowerCase();
	if (wwwAuth.includes('use_dpop_nonce')) return true;
	try {
		const body = (await res.clone().json()) as { error?: string };
		return body?.error === 'use_dpop_nonce';
	} catch {
		return false;
	}
}

export async function dpopFetch(
	url: string,
	options: {
		method: string;
		privateJwkJson: string;
		accessToken?: string;
		dpopNonce?: string;
		headers?: Record<string, string>;
		body?: BodyInit;
		signal?: AbortSignal;
	}
): Promise<{ response: Response; dpopNonce: string }> {
	assertPublicHttpsUrl(url, 'ATProto endpoint');
	let nonce = options.dpopNonce || '';

	for (let attempt = 0; attempt < 2; attempt++) {
		const headers: Record<string, string> = {
			'User-Agent': 'FediScrobble/0.4.0',
			...(options.headers ?? {}),
			DPoP: buildDpopProof({
				privateJwkJson: options.privateJwkJson,
				method: options.method,
				url,
				nonce: nonce || undefined,
				accessToken: options.accessToken || undefined
			})
		};
		if (options.accessToken) {
			headers.Authorization = `DPoP ${options.accessToken}`;
		}

		const response = await safePublicFetch(
			url,
			{
				method: options.method,
				headers,
				body: options.body,
				signal: options.signal ?? AbortSignal.timeout(10_000)
			},
			0
		);

		const serverNonce = response.headers.get('dpop-nonce') || '';
		if (serverNonce) {
			nonce = serverNonce;
		}

		if (attempt === 0 && (await needsDpopNonceRetry(response))) {
			await response.body?.cancel().catch(() => {});
			continue;
		}

		return { response, dpopNonce: nonce };
	}

	throw new Error('DPoP request failed after nonce retry');
}

export async function discoverAtProtoOAuthServer(
	pdsUrl: string
): Promise<AtProtoOAuthServerMetadata> {
	const pdsOrigin = assertPublicHttpsUrl(pdsUrl, 'PDS URL').origin;
	const prRes = await safePublicFetch(`${pdsOrigin}/.well-known/oauth-protected-resource`, {
		headers: { 'User-Agent': 'FediScrobble/0.4.0' },
		signal: AbortSignal.timeout(8_000)
	});
	if (!prRes.ok) {
		throw new Error(`Could not discover PDS OAuth resource metadata (HTTP ${prRes.status})`);
	}

	const prData = await readBoundedJson<{ resource?: unknown; authorization_servers?: unknown }>(
		prRes
	);
	if (typeof prData?.resource === 'string' && prData.resource.trim()) {
		const resourceOrigin = assertPublicHttpsUrl(
			prData.resource.trim(),
			'OAuth protected resource'
		).origin;
		if (resourceOrigin !== pdsOrigin) {
			throw new Error('OAuth protected resource metadata origin mismatch');
		}
	}
	const servers = Array.isArray(prData?.authorization_servers)
		? prData.authorization_servers.filter((s): s is string => typeof s === 'string' && Boolean(s))
		: [];
	if (servers.length === 0) {
		throw new Error('PDS did not advertise an OAuth authorization server');
	}

	const issuer = assertPublicHttpsUrl(servers[0], 'OAuth authorization server').href.replace(
		/\/+$/,
		''
	);

	const asRes = await safePublicFetch(`${issuer}/.well-known/oauth-authorization-server`, {
		headers: { 'User-Agent': 'FediScrobble/0.4.0' },
		signal: AbortSignal.timeout(8_000)
	});
	if (!asRes.ok) {
		throw new Error(`Could not fetch OAuth authorization server metadata (HTTP ${asRes.status})`);
	}

	const asData = await readBoundedJson<{
		issuer?: unknown;
		authorization_endpoint?: unknown;
		token_endpoint?: unknown;
		pushed_authorization_request_endpoint?: unknown;
		revocation_endpoint?: unknown;
		scopes_supported?: unknown;
	}>(asRes);

	if (
		Array.isArray(asData?.scopes_supported) &&
		asData.scopes_supported.length > 0 &&
		!asData.scopes_supported.includes('atproto')
	) {
		throw new Error('Authorization server does not advertise support for the atproto scope');
	}

	const metaIssuer =
		typeof asData?.issuer === 'string' ? asData.issuer.trim().replace(/\/+$/, '') : '';
	const authorizationEndpoint =
		typeof asData?.authorization_endpoint === 'string' ? asData.authorization_endpoint.trim() : '';
	const tokenEndpoint =
		typeof asData?.token_endpoint === 'string' ? asData.token_endpoint.trim() : '';
	const parEndpoint =
		typeof asData?.pushed_authorization_request_endpoint === 'string'
			? asData.pushed_authorization_request_endpoint.trim()
			: '';
	const revocationEndpoint =
		typeof asData?.revocation_endpoint === 'string' && asData.revocation_endpoint.trim()
			? assertPublicHttpsUrl(asData.revocation_endpoint.trim(), 'OAuth revocation endpoint').href
			: null;

	if (!metaIssuer || metaIssuer !== issuer) {
		throw new Error('Authorization server issuer metadata mismatch');
	}
	if (!authorizationEndpoint || !tokenEndpoint || !parEndpoint) {
		throw new Error('Authorization server metadata is missing required OAuth endpoints');
	}

	assertPublicHttpsUrl(authorizationEndpoint, 'OAuth authorization endpoint');
	assertPublicHttpsUrl(tokenEndpoint, 'OAuth token endpoint');
	assertPublicHttpsUrl(parEndpoint, 'OAuth PAR endpoint');

	return {
		issuer: metaIssuer,
		authorizationEndpoint,
		tokenEndpoint,
		parEndpoint,
		revocationEndpoint
	};
}

function parseJwtExpiry(token: string): Date | null {
	try {
		const parts = token.split('.');
		if (parts.length < 2) return null;
		const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
			exp?: unknown;
		};
		if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
			return new Date(payload.exp * 1000 - 60_000);
		}
	} catch {
		return null;
	}
	return null;
}

function computeTokenExpiresAt(accessToken: string, expiresIn: unknown): Date {
	if (typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0) {
		const effectiveSec = Math.max(30, Math.floor(expiresIn) - 60);
		return new Date(Date.now() + effectiveSec * 1000);
	}
	if (typeof expiresIn === 'string' && /^\d+$/.test(expiresIn)) {
		const parsed = Number(expiresIn);
		if (parsed > 0) {
			const effectiveSec = Math.max(30, parsed - 60);
			return new Date(Date.now() + effectiveSec * 1000);
		}
	}
	return parseJwtExpiry(accessToken) ?? new Date(Date.now() + DEFAULT_OAUTH_TOKEN_TTL_MS);
}

async function extractOAuthErrorDetail(res: Response): Promise<string> {
	try {
		const body = (await res.clone().json()) as {
			error?: unknown;
			error_description?: unknown;
			message?: unknown;
		};
		const parts = [body.error, body.error_description, body.message].filter(
			(v): v is string => typeof v === 'string' && Boolean(v.trim())
		);
		return parts.join(': ');
	} catch {
		return '';
	}
}

export async function startAtProtoOAuthFlow(params: {
	actorId: string;
	handle: string;
	did: string;
	pdsUrl: string;
	publicOrigin: string;
	syncInbound?: boolean;
	syncOutbound?: boolean;
}): Promise<{ authorizeUrl: string; encryptedCookie: string }> {
	const metadata = buildAtProtoClientMetadata(params.publicOrigin);
	const server = await discoverAtProtoOAuthServer(params.pdsUrl);
	const { codeVerifier, codeChallenge } = generatePkcePair();
	const dpopKeyJwk = generateDpopPrivateJwk();
	const state = randomBytes(24).toString('base64url');
	const redirectUri = metadata.redirect_uris[0];

	const parBody = new URLSearchParams({
		client_id: metadata.client_id,
		redirect_uri: redirectUri,
		response_type: 'code',
		scope: ATPROTO_OAUTH_SCOPES,
		state,
		code_challenge: codeChallenge,
		code_challenge_method: 'S256',
		login_hint: params.handle || params.did
	});

	const { response: parRes, dpopNonce } = await dpopFetch(server.parEndpoint, {
		method: 'POST',
		privateJwkJson: dpopKeyJwk,
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: parBody.toString()
	});

	if (parRes.status !== 200 && parRes.status !== 201) {
		const detail = await extractOAuthErrorDetail(parRes);
		throw new Error(
			`ATProto OAuth PAR request failed (HTTP ${parRes.status})${detail ? `: ${detail}` : ''}`
		);
	}

	const parJson = await readBoundedJson<{ request_uri?: unknown }>(parRes);
	const requestUri = typeof parJson?.request_uri === 'string' ? parJson.request_uri.trim() : '';
	if (!requestUri) {
		throw new Error('ATProto OAuth PAR response omitted request_uri');
	}

	const authorizeTarget = new URL(server.authorizationEndpoint);
	authorizeTarget.searchParams.set('client_id', metadata.client_id);
	authorizeTarget.searchParams.set('request_uri', requestUri);

	const cookiePayload: AtProtoOAuthCookiePayload = {
		state,
		actorId: params.actorId,
		handle: params.handle,
		did: params.did,
		pdsUrl: params.pdsUrl,
		issuer: server.issuer,
		tokenEndpoint: server.tokenEndpoint,
		revocationEndpoint: server.revocationEndpoint,
		codeVerifier,
		dpopKeyJwk,
		dpopNonce,
		redirectUri,
		clientId: metadata.client_id,
		syncInbound: params.syncInbound,
		syncOutbound: params.syncOutbound,
		createdAt: Date.now()
	};

	const encryptedCookie = encryptSecret(JSON.stringify(cookiePayload));
	return { authorizeUrl: authorizeTarget.href, encryptedCookie };
}

export function parseAtProtoOAuthCookie(
	cookieRaw: string | undefined
): AtProtoOAuthCookiePayload | null {
	if (!cookieRaw) return null;
	try {
		const parsed = JSON.parse(decryptStrictSecret(cookieRaw)) as Partial<AtProtoOAuthCookiePayload>;
		if (
			!parsed ||
			typeof parsed !== 'object' ||
			typeof parsed.state !== 'string' ||
			typeof parsed.actorId !== 'string' ||
			typeof parsed.pdsUrl !== 'string' ||
			typeof parsed.issuer !== 'string' ||
			typeof parsed.tokenEndpoint !== 'string' ||
			typeof parsed.codeVerifier !== 'string' ||
			typeof parsed.dpopKeyJwk !== 'string' ||
			typeof parsed.redirectUri !== 'string' ||
			typeof parsed.clientId !== 'string' ||
			typeof parsed.createdAt !== 'number' ||
			!Number.isFinite(parsed.createdAt)
		) {
			return null;
		}
		if (Date.now() - parsed.createdAt > ATPROTO_OAUTH_STATE_TTL_MS) {
			return null;
		}
		assertPublicHttpsUrl(parsed.pdsUrl, 'PDS URL');
		assertPublicHttpsUrl(parsed.issuer, 'OAuth issuer');
		assertPublicHttpsUrl(parsed.tokenEndpoint, 'OAuth token endpoint');
		let revocationEndpoint: string | null = null;
		if (parsed.revocationEndpoint !== undefined && parsed.revocationEndpoint !== null) {
			if (typeof parsed.revocationEndpoint !== 'string') {
				return null;
			}
			assertPublicHttpsUrl(parsed.revocationEndpoint, 'OAuth revocation endpoint');
			revocationEndpoint = parsed.revocationEndpoint;
		}
		return {
			state: parsed.state,
			actorId: parsed.actorId,
			handle: typeof parsed.handle === 'string' ? parsed.handle : '',
			did: typeof parsed.did === 'string' ? parsed.did : '',
			pdsUrl: parsed.pdsUrl,
			issuer: parsed.issuer,
			tokenEndpoint: parsed.tokenEndpoint,
			revocationEndpoint,
			codeVerifier: parsed.codeVerifier,
			dpopKeyJwk: parsed.dpopKeyJwk,
			dpopNonce: typeof parsed.dpopNonce === 'string' ? parsed.dpopNonce : '',
			redirectUri: parsed.redirectUri,
			clientId: parsed.clientId,
			syncInbound: typeof parsed.syncInbound === 'boolean' ? parsed.syncInbound : undefined,
			syncOutbound: typeof parsed.syncOutbound === 'boolean' ? parsed.syncOutbound : undefined,
			createdAt: parsed.createdAt
		};
	} catch {
		return null;
	}
}

export async function exchangeAtProtoOAuthCode(params: {
	code: string;
	codeVerifier: string;
	dpopKeyJwk: string;
	tokenEndpoint: string;
	clientId: string;
	redirectUri: string;
	expectedIssuer: string;
	callbackIss: string | null;
	dpopNonce?: string;
}): Promise<AtProtoOAuthTokenResponse> {
	const normalizedExpected = params.expectedIssuer.trim().replace(/\/+$/, '');
	const normalizedCallback = (params.callbackIss || '').trim().replace(/\/+$/, '');
	if (!normalizedCallback || normalizedCallback !== normalizedExpected) {
		throw new Error('Authorization server issuer mismatch on OAuth callback');
	}

	const formBody = new URLSearchParams({
		grant_type: 'authorization_code',
		code: params.code,
		redirect_uri: params.redirectUri,
		client_id: params.clientId,
		code_verifier: params.codeVerifier
	});

	const { response, dpopNonce } = await dpopFetch(params.tokenEndpoint, {
		method: 'POST',
		privateJwkJson: params.dpopKeyJwk,
		dpopNonce: params.dpopNonce,
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: formBody.toString()
	});

	if (!response.ok) {
		const detail = await extractOAuthErrorDetail(response);
		throw new Error(
			`ATProto OAuth token exchange failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`
		);
	}

	const data = await readBoundedJson<{
		access_token?: unknown;
		refresh_token?: unknown;
		sub?: unknown;
		expires_in?: unknown;
		scope?: unknown;
	}>(response);

	const accessToken = typeof data?.access_token === 'string' ? data.access_token.trim() : '';
	const refreshToken = typeof data?.refresh_token === 'string' ? data.refresh_token.trim() : '';
	const sub = typeof data?.sub === 'string' ? data.sub.trim() : '';
	const scope = typeof data?.scope === 'string' ? data.scope.trim() : ATPROTO_OAUTH_SCOPES;

	if (!accessToken) {
		throw new Error('ATProto OAuth token response omitted access_token');
	}
	if (!sub) {
		throw new Error('ATProto OAuth token response omitted sub DID');
	}

	return {
		did: sub,
		accessToken,
		refreshToken,
		expiresAt: computeTokenExpiresAt(accessToken, data?.expires_in),
		dpopNonce,
		scope
	};
}

export async function refreshAtProtoOAuthToken(params: {
	refreshToken: string;
	dpopKeyJwk: string;
	tokenEndpoint: string;
	clientId: string;
	dpopNonce?: string;
}): Promise<{
	accessToken: string;
	refreshToken: string;
	expiresAt: Date;
	dpopNonce: string;
}> {
	if (!params.refreshToken || !params.dpopKeyJwk || !params.tokenEndpoint) {
		throw new Error('ATProto OAuth refresh credentials are incomplete — reconnect Bluesky');
	}

	const formBody = new URLSearchParams({
		grant_type: 'refresh_token',
		refresh_token: params.refreshToken,
		client_id: params.clientId
	});

	const { response, dpopNonce } = await dpopFetch(params.tokenEndpoint, {
		method: 'POST',
		privateJwkJson: params.dpopKeyJwk,
		dpopNonce: params.dpopNonce,
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: formBody.toString()
	});

	if (!response.ok) {
		const detail = await extractOAuthErrorDetail(response);
		throw new Error(
			`ATProto OAuth token refresh failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`
		);
	}

	const data = await readBoundedJson<{
		access_token?: unknown;
		refresh_token?: unknown;
		expires_in?: unknown;
	}>(response);

	const accessToken = typeof data?.access_token === 'string' ? data.access_token.trim() : '';
	if (!accessToken) {
		throw new Error('ATProto OAuth refresh response omitted access_token');
	}
	const rotatedRefresh =
		typeof data?.refresh_token === 'string' && data.refresh_token.trim()
			? data.refresh_token.trim()
			: params.refreshToken;

	return {
		accessToken,
		refreshToken: rotatedRefresh,
		expiresAt: computeTokenExpiresAt(accessToken, data?.expires_in),
		dpopNonce
	};
}

export async function revokeAtProtoOAuthToken(params: {
	token: string;
	dpopKeyJwk: string;
	revocationEndpoint: string;
	clientId: string;
	dpopNonce?: string;
}): Promise<void> {
	if (!params.token || !params.dpopKeyJwk || !params.revocationEndpoint) return;
	try {
		const formBody = new URLSearchParams({
			token: params.token,
			client_id: params.clientId
		});
		await dpopFetch(params.revocationEndpoint, {
			method: 'POST',
			privateJwkJson: params.dpopKeyJwk,
			dpopNonce: params.dpopNonce,
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded'
			},
			body: formBody.toString(),
			signal: AbortSignal.timeout(5_000)
		});
	} catch {
		// Best-effort revocation; local credentials are still removed
	}
}
