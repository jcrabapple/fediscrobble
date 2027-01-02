import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Cookies } from '@sveltejs/kit';
import { and, asc, eq, gt, lt } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from './crypto';
import { db } from './db';
import {
	actors,
	apiTokens,
	localAccounts,
	mobileAuthCodes,
	oauthApps,
	oauthStates,
	sessions
} from './db/schema';
import { getPublicOrigin, isPrivateHost, safePublicFetch } from './url';

export const SESSION_COOKIE_NAME = 'fs_session';
export const OAUTH_STATE_COOKIE_NAME = 'fs_oauth_state';
export const AUTH_ERROR_COOKIE_NAME = 'fs_auth_error';
export const OAUTH_SCOPES = 'read:accounts read:search write:statuses write:media';
export const MOBILE_CALLBACK_URI = 'fediscrobble://auth/callback';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MOBILE_CODE_TTL_MS = 2 * 60 * 1000;
const AUTH_ERROR_COOKIE_MAX_AGE_SEC = 60;
export const PROFILE_SYNC_TTL_MS = 5 * 60 * 1000;
const MAX_SYNC_TRACKING_ENTRIES = 10_000;
const lastSyncAttemptByActorId = new Map<string, number>();
const inFlightProfileSyncs = new Set<string>();

function recordSyncAttempt(actorId: string, now = Date.now()): void {
	for (const [id, ts] of lastSyncAttemptByActorId) {
		if (now - ts > PROFILE_SYNC_TTL_MS) {
			lastSyncAttemptByActorId.delete(id);
		} else {
			break;
		}
	}
	lastSyncAttemptByActorId.delete(actorId);
	lastSyncAttemptByActorId.set(actorId, now);
	while (lastSyncAttemptByActorId.size > MAX_SYNC_TRACKING_ENTRIES) {
		const oldestKey = lastSyncAttemptByActorId.keys().next().value;
		if (oldestKey === undefined) break;
		lastSyncAttemptByActorId.delete(oldestKey);
	}
}

function scheduleBackgroundProfileSync(params: {
	actorId: string;
	username: string;
	instanceDomain: string;
	accessToken: string;
}): void {
	const { actorId } = params;
	if (inFlightProfileSyncs.has(actorId)) return;
	inFlightProfileSyncs.add(actorId);
	recordSyncAttempt(actorId, Date.now());
	void syncLocalActorFromMastodon(params)
		.catch(() => {
			// Suppress background sync failures to prevent unhandled promise rejections
		})
		.finally(() => {
			inFlightProfileSyncs.delete(actorId);
		});
}

export function isAllowedMobileRedirectUri(uri: string): boolean {
	const trimmed = uri.trim();
	if (trimmed === MOBILE_CALLBACK_URI) return true;
	// RFC 8252 loopback redirect for first-party Desktop & CLI clients
	try {
		const parsed = new URL(trimmed);
		if (
			parsed.protocol === 'http:' &&
			parsed.hostname === '127.0.0.1' &&
			parsed.pathname === '/callback' &&
			!parsed.search &&
			!parsed.hash &&
			!parsed.username &&
			!parsed.password
		) {
			const port = Number(parsed.port);
			return Number.isInteger(port) && port >= 1024 && port <= 65535;
		}
	} catch {
		return false;
	}
	return false;
}

export function isValidPkceChallenge(challenge: string): boolean {
	return /^[A-Za-z0-9_-]{43,128}$/.test(challenge);
}

export function verifyPkceVerifier(verifier: string, expectedChallenge: string): boolean {
	if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
	if (!isValidPkceChallenge(expectedChallenge)) return false;
	const computed = createHash('sha256').update(verifier).digest('base64url');
	if (Buffer.byteLength(computed) !== Buffer.byteLength(expectedChallenge)) return false;
	return timingSafeEqual(Buffer.from(computed), Buffer.from(expectedChallenge));
}

export function sanitizeAvatarUrl(rawAvatar: string | undefined): string | null {
	if (!rawAvatar || typeof rawAvatar !== 'string') return null;
	try {
		const parsed = new URL(rawAvatar.trim());
		if (
			(parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
			isPrivateHost(parsed.hostname)
		) {
			return null;
		}
		return parsed.href;
	} catch {
		return null;
	}
}

export function getAllowedInstances(): string[] {
	return (process.env.ALLOWED_INSTANCES || '')
		.split(',')
		.map((s) => s.trim().toLowerCase().replace(/\.+$/, ''))
		.filter(Boolean);
}

export function isInstanceAllowed(domain: string): boolean {
	const allowed = getAllowedInstances();
	if (allowed.length === 0) return true;
	const lower = domain.toLowerCase();
	return allowed.some((rule) => {
		if (rule.startsWith('*.')) {
			const suffix = rule.slice(1); // ".example.org"
			return lower.endsWith(suffix) && lower.length > suffix.length;
		}
		return lower === rule;
	});
}

export function normalizeInstanceDomain(rawInput: string): string {
	let cleaned = rawInput.trim().toLowerCase();
	if (!cleaned) {
		throw new Error('Please enter your Fediverse handle or instance domain.');
	}
	cleaned = cleaned.replace(/^https?:\/\//, '').split('/')[0];
	if (cleaned.startsWith('@')) {
		cleaned = cleaned.slice(1);
	}
	if (cleaned.includes('@')) {
		const parts = cleaned.split('@');
		cleaned = parts[parts.length - 1];
	}
	cleaned = cleaned.replace(/\.+$/, '');
	if (
		!cleaned ||
		cleaned.startsWith('.') ||
		cleaned.includes('..') ||
		!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(cleaned) ||
		!/\.[a-z]{2,}$/i.test(cleaned) ||
		isPrivateHost(cleaned)
	) {
		throw new Error(`Invalid Fediverse instance domain: ${cleaned}`);
	}
	if (!isInstanceAllowed(cleaned)) {
		throw new Error(`Logins from ${cleaned} are not enabled on this FediScrobble server.`);
	}
	return cleaned;
}

export function sanitizeUsername(raw: string): string {
	const base = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_]/g, '_')
		.replace(/^_+|_+$/g, '');
	return base || 'listener';
}

export function hashScrobbleToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

function hashSessionId(sessionId: string): string {
	return createHash('sha256').update(sessionId).digest('hex');
}

export function generateScrobbleToken(): string {
	return `fs_${randomBytes(24).toString('hex')}`;
}

export async function ensureOAuthApp(
	instanceDomain: string,
	redirectUri: string,
	websiteOrigin?: string
) {
	if (!isInstanceAllowed(instanceDomain) || isPrivateHost(instanceDomain)) {
		throw new Error(`Disallowed OAuth instance: ${instanceDomain}`);
	}

	const [existing] = await db
		.select()
		.from(oauthApps)
		.where(eq(oauthApps.instanceDomain, instanceDomain))
		.limit(1);

	if (existing && existing.redirectUri === redirectUri && existing.scopes === OAUTH_SCOPES) {
		return {
			...existing,
			clientSecret: decryptSecret(existing.clientSecret)
		};
	}

	const website =
		websiteOrigin ||
		(process.env.PUBLIC_ORIGIN?.trim() || 'https://fediscrobble.app').replace(/\/+$/, '');

	let response: Response;
	try {
		response = await safePublicFetch(
			`https://${instanceDomain}/api/v1/apps`,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					client_name: 'FediScrobble',
					redirect_uris: redirectUri,
					scopes: OAUTH_SCOPES,
					website
				})
			},
			0
		);
	} catch (err) {
		if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
			throw new Error(`Timed out connecting to ${instanceDomain}. Please try again in a moment.`, {
				cause: err
			});
		}
		if (err instanceof Error && err.message.includes('Private or loopback')) {
			throw new Error(`Logins from ${instanceDomain} are not allowed.`, { cause: err });
		}
		throw new Error(
			`Could not reach ${instanceDomain}. Check your handle and make sure the server is online, then try again.`,
			{ cause: err }
		);
	}

	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		if (response.status === 404 || response.status === 405) {
			throw new Error(
				`${instanceDomain} does not appear to be a Mastodon-compatible Fediverse server (HTTP ${response.status}). Check the domain in your handle.`
			);
		}
		throw new Error(
			`${instanceDomain} returned HTTP ${response.status} while starting sign-in. Please try again in a moment.`
		);
	}

	let data: { client_id?: string; client_secret?: string };
	try {
		data = (await response.json()) as { client_id?: string; client_secret?: string };
	} catch {
		throw new Error(
			`${instanceDomain} did not return a valid Mastodon OAuth response. Check the domain in your handle.`
		);
	}
	if (
		typeof data.client_id !== 'string' ||
		!data.client_id ||
		typeof data.client_secret !== 'string' ||
		!data.client_secret
	) {
		throw new Error(
			`${instanceDomain} did not return a valid Mastodon OAuth response. Check the domain in your handle.`
		);
	}

	const encryptedSecret = encryptSecret(data.client_secret);
	const record = {
		instanceDomain,
		redirectUri,
		scopes: OAUTH_SCOPES,
		clientId: data.client_id,
		clientSecret: encryptedSecret,
		createdAt: new Date()
	};

	await db
		.insert(oauthApps)
		.values(record)
		.onConflictDoUpdate({
			target: oauthApps.instanceDomain,
			set: {
				redirectUri: record.redirectUri,
				scopes: record.scopes,
				clientId: record.clientId,
				clientSecret: record.clientSecret
			}
		});

	return {
		...record,
		clientSecret: data.client_secret
	};
}

export async function createOAuthState(
	instanceDomain: string,
	redirectUri: string,
	mobile?: { redirectUri: string; codeChallenge: string; state: string }
): Promise<string> {
	const now = new Date();
	await db.delete(oauthStates).where(lt(oauthStates.expiresAt, now));

	const state = randomBytes(24).toString('hex');
	await db.insert(oauthStates).values({
		state,
		instanceDomain,
		redirectUri,
		mobileRedirectUri: mobile?.redirectUri ?? null,
		mobileCodeChallenge: mobile?.codeChallenge ?? null,
		mobileState: mobile?.state ?? null,
		expiresAt: new Date(now.getTime() + OAUTH_STATE_TTL_MS)
	});
	return state;
}

export async function consumeOAuthState(state: string) {
	const [record] = await db
		.delete(oauthStates)
		.where(and(eq(oauthStates.state, state), gt(oauthStates.expiresAt, new Date())))
		.returning();

	return record ?? null;
}

export async function consumeOAuthStateForError(state: string) {
	const trimmed = state.trim();
	if (!trimmed) return null;
	const [record] = await db.delete(oauthStates).where(eq(oauthStates.state, trimmed)).returning({
		mobileRedirectUri: oauthStates.mobileRedirectUri,
		mobileState: oauthStates.mobileState
	});

	return record ?? null;
}

export interface PrepareMastodonOAuthLoginParams {
	rawHandle: string;
	url: URL;
	cookies?: Cookies;
	mobile?: { redirectUri: string; codeChallenge: string; state: string };
	invalidHandleFallback?: string;
}

export type PrepareMastodonOAuthLoginResult =
	| {
			ok: true;
			authorizeUrl: string;
			instanceDomain: string;
			redirectUri: string;
			state: string;
	  }
	| {
			ok: false;
			status: 400 | 422;
			error: string;
	  };

export async function resolveOAuthInstanceDomain(rawInput: string): Promise<string> {
	const handleDomain = normalizeInstanceDomain(rawInput);
	const stripped = rawInput
		.trim()
		.replace(/^https?:\/\//i, '')
		.replace(/^@/, '')
		.split('/')[0];
	const atIdx = stripped.indexOf('@');
	if (atIdx <= 0) return handleDomain;

	const user = stripped.slice(0, atIdx).trim().toLowerCase();
	if (!user || user.includes('@')) return handleDomain;

	try {
		const wfUrl = `https://${handleDomain}/.well-known/webfinger?resource=acct:${encodeURIComponent(user)}@${encodeURIComponent(handleDomain)}`;
		const resp = await safePublicFetch(
			wfUrl,
			{
				headers: { Accept: 'application/jrd+json, application/json' },
				signal: AbortSignal.timeout(4000)
			},
			3
		);
		if (!resp.ok) {
			await resp.body?.cancel().catch(() => {});
			return handleDomain;
		}
		const jrd = (await resp.json()) as {
			links?: Array<{ rel?: string; type?: string; href?: string }>;
		};
		const selfLink = jrd.links?.find(
			(l) =>
				l.rel === 'self' &&
				typeof l.href === 'string' &&
				(!l.type || l.type.includes('activity+json') || l.type.includes('ld+json'))
		);
		if (selfLink?.href) {
			const parsed = new URL(selfLink.href);
			const apiHost = parsed.host.toLowerCase().replace(/\.+$/, '');
			if (
				parsed.protocol === 'https:' &&
				apiHost &&
				!isPrivateHost(apiHost) &&
				isInstanceAllowed(apiHost)
			) {
				return apiHost;
			}
		}
	} catch {
		// Fall back to the handle's domain when WebFinger is unavailable
	}
	return handleDomain;
}

export async function prepareMastodonOAuthLogin(
	params: PrepareMastodonOAuthLoginParams
): Promise<PrepareMastodonOAuthLoginResult> {
	let instanceDomain: string;
	try {
		instanceDomain = await resolveOAuthInstanceDomain(params.rawHandle);
	} catch (err) {
		return {
			ok: false,
			status: 400,
			error: err instanceof Error ? err.message : (params.invalidHandleFallback ?? 'Invalid handle')
		};
	}

	const isDevLoopback =
		process.env.NODE_ENV !== 'production' &&
		(params.url.hostname === 'localhost' || params.url.hostname === '127.0.0.1');
	const origin = isDevLoopback ? params.url.origin : getPublicOrigin(params.url.origin);
	const redirectUri = `${origin}/auth/callback`;

	let app: Awaited<ReturnType<typeof ensureOAuthApp>>;
	try {
		app = await ensureOAuthApp(instanceDomain, redirectUri, origin);
	} catch (err) {
		// Return 422 (not 502) so reverse proxies like Cloudflare do not intercept the
		// response and strip SvelteKit's use:enhance JSON error payload.
		return {
			ok: false,
			status: 422,
			error: err instanceof Error ? err.message : `Could not reach ${instanceDomain}`
		};
	}

	const state = await createOAuthState(instanceDomain, redirectUri, params.mobile);
	const isSecure = origin.startsWith('https://') || params.url.protocol === 'https:';

	params.cookies?.set(OAUTH_STATE_COOKIE_NAME, state, {
		path: '/auth/callback',
		httpOnly: true,
		sameSite: 'lax',
		secure: isSecure,
		maxAge: 600
	});

	const authUrl = new URL(`https://${instanceDomain}/oauth/authorize`);
	authUrl.searchParams.set('client_id', app.clientId);
	authUrl.searchParams.set('scope', OAUTH_SCOPES);
	authUrl.searchParams.set('redirect_uri', redirectUri);
	authUrl.searchParams.set('response_type', 'code');
	authUrl.searchParams.set('state', state);

	return {
		ok: true,
		authorizeUrl: authUrl.toString(),
		instanceDomain,
		redirectUri,
		state
	};
}

export function setAuthErrorFlash(cookies: Cookies, message: string, isSecure: boolean): void {
	cookies.set(AUTH_ERROR_COOKIE_NAME, message, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: isSecure,
		maxAge: AUTH_ERROR_COOKIE_MAX_AGE_SEC
	});
}

export function consumeAuthErrorFlash(cookies?: Cookies): string | null {
	const message = cookies?.get(AUTH_ERROR_COOKIE_NAME);
	if (!message) return null;
	cookies?.delete(AUTH_ERROR_COOKIE_NAME, { path: '/' });
	return message;
}

export async function createMobileAuthCode(
	actorId: string,
	codeChallenge: string,
	redirectUri: string
): Promise<string> {
	const now = new Date();
	await db.delete(mobileAuthCodes).where(lt(mobileAuthCodes.expiresAt, now));

	const rawCode = randomBytes(32).toString('base64url');
	const codeHash = hashScrobbleToken(rawCode);
	await db.insert(mobileAuthCodes).values({
		codeHash,
		actorId,
		codeChallenge,
		redirectUri,
		expiresAt: new Date(now.getTime() + MOBILE_CODE_TTL_MS)
	});
	return rawCode;
}

export function consumeMobileAuthCode(
	rawCode: string,
	codeVerifier: string
): Promise<{ actorId: string; redirectUri: string } | null> {
	const trimmed = rawCode.trim();
	if (!trimmed || !codeVerifier) return Promise.resolve(null);
	const codeHash = hashScrobbleToken(trimmed);
	const now = new Date();

	const consumed = db.transaction(
		(tx) => {
			tx.delete(mobileAuthCodes).where(lt(mobileAuthCodes.expiresAt, now)).run();
			const row = tx
				.delete(mobileAuthCodes)
				.where(and(eq(mobileAuthCodes.codeHash, codeHash), gt(mobileAuthCodes.expiresAt, now)))
				.returning()
				.get();
			return row ?? null;
		},
		{ behavior: 'immediate' }
	);

	if (!consumed) return Promise.resolve(null);
	if (!verifyPkceVerifier(codeVerifier, consumed.codeChallenge)) {
		return Promise.resolve(null);
	}
	return Promise.resolve({
		actorId: consumed.actorId,
		redirectUri: consumed.redirectUri
	});
}

export async function issueDeviceApiToken(actorId: string, deviceName: string): Promise<string> {
	const cleanName = deviceName.trim().slice(0, 80) || 'Mobile device';
	const rawToken = generateScrobbleToken();
	await db.insert(apiTokens).values({
		actorId,
		tokenHash: hashScrobbleToken(rawToken),
		name: cleanName
	});
	return rawToken;
}

export async function revokeDeviceApiToken(rawToken: string): Promise<boolean> {
	const trimmed = rawToken.trim();
	if (!trimmed) return false;
	const tokenHash = hashScrobbleToken(trimmed);
	const deleted = await db
		.delete(apiTokens)
		.where(eq(apiTokens.tokenHash, tokenHash))
		.returning({ id: apiTokens.id });
	return deleted.length > 0;
}

export async function createSession(actorId: string, cookies: Cookies, isSecure: boolean) {
	const now = new Date();
	const priorRaw = cookies.get(SESSION_COOKIE_NAME);
	if (priorRaw) {
		const priorHashed = hashSessionId(priorRaw);
		await db.delete(sessions).where(eq(sessions.id, priorHashed));
	}
	await db.delete(sessions).where(lt(sessions.expiresAt, now));

	const sessionId = randomBytes(32).toString('hex');
	const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

	await db.insert(sessions).values({
		id: hashSessionId(sessionId),
		actorId,
		expiresAt
	});

	cookies.set(SESSION_COOKIE_NAME, sessionId, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: isSecure,
		expires: expiresAt
	});
}

export async function syncLocalActorFromMastodon(params: {
	actorId: string;
	username: string;
	instanceDomain: string;
	accessToken: string;
}): Promise<{ displayName: string; avatarUrl: string | null; updatedAt: Date } | null> {
	const { actorId, username, instanceDomain, accessToken } = params;
	if (!accessToken || !instanceDomain || isPrivateHost(instanceDomain)) return null;

	recordSyncAttempt(actorId, Date.now());
	try {
		const resp = await safePublicFetch(
			`https://${instanceDomain}/api/v1/accounts/verify_credentials`,
			{
				headers: { Authorization: `Bearer ${accessToken}` },
				signal: AbortSignal.timeout(2500)
			},
			0
		);
		if (!resp.ok) return null;

		const profile = (await resp.json()) as {
			display_name?: string;
			avatar?: string;
		};
		const displayName =
			typeof profile.display_name === 'string' && profile.display_name.trim()
				? profile.display_name.trim()
				: username;
		const avatarUrl = sanitizeAvatarUrl(profile.avatar);
		const updatedAt = new Date();

		await db
			.update(actors)
			.set({
				displayName,
				...(profile.avatar !== undefined ? { avatarUrl } : {}),
				updatedAt
			})
			.where(eq(actors.id, actorId));

		return { displayName, avatarUrl, updatedAt };
	} catch {
		return null;
	}
}

export async function getSessionUser(cookies: Cookies) {
	const sessionId = cookies.get(SESSION_COOKIE_NAME);
	if (!sessionId) return null;

	const hashed = hashSessionId(sessionId);
	const [row] = await db
		.select({
			session: sessions,
			actor: actors,
			account: localAccounts
		})
		.from(sessions)
		.innerJoin(actors, eq(sessions.actorId, actors.id))
		.innerJoin(localAccounts, eq(localAccounts.actorId, actors.id))
		.where(and(eq(sessions.id, hashed), gt(sessions.expiresAt, new Date())))
		.limit(1);

	if (!row) return null;
	const accessToken = decryptSecret(row.account.accessToken);
	const now = Date.now();
	const lastAttempt = lastSyncAttemptByActorId.get(row.actor.id) ?? 0;
	if (
		accessToken &&
		!inFlightProfileSyncs.has(row.actor.id) &&
		now - row.actor.updatedAt.getTime() > PROFILE_SYNC_TTL_MS &&
		now - lastAttempt > PROFILE_SYNC_TTL_MS
	) {
		scheduleBackgroundProfileSync({
			actorId: row.actor.id,
			username: row.account.username,
			instanceDomain: row.account.instanceDomain,
			accessToken
		});
	}

	return {
		actor: row.actor,
		account: {
			...row.account,
			accessToken
		}
	};
}

export async function destroySession(cookies: Cookies) {
	const sessionId = cookies.get(SESSION_COOKIE_NAME);
	if (sessionId) {
		const hashed = hashSessionId(sessionId);
		await db.delete(sessions).where(eq(sessions.id, hashed));
	}
	cookies.delete(SESSION_COOKIE_NAME, { path: '/' });
}

export async function isInstanceAdmin(
	actorId: string,
	username: string,
	handle: string
): Promise<boolean> {
	const configured = (process.env.ADMIN_HANDLES || process.env.ADMIN_USERNAMES || '')
		.split(',')
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);

	if (configured.length > 0) {
		const [acct] = await db
			.select({
				instanceDomain: localAccounts.instanceDomain,
				mastodonActorUri: localAccounts.mastodonActorUri
			})
			.from(localAccounts)
			.where(eq(localAccounts.actorId, actorId))
			.limit(1);

		const normUser = username.toLowerCase();
		const normHandle = handle.toLowerCase();
		const strippedHandle = normHandle.startsWith('@') ? normHandle.slice(1) : normHandle;

		// Extract remote Fediverse handle (e.g. jcrabapple@dmv.community) when available
		let remoteFediverseHandle = '';
		if (acct) {
			try {
				const parsedUri = new URL(acct.mastodonActorUri);
				const m = parsedUri.pathname.match(/^\/(?:users\/|@)?([^/?#]+)\/?$/);
				if (m?.[1]) {
					remoteFediverseHandle = `${decodeURIComponent(m[1]).toLowerCase()}@${acct.instanceDomain.toLowerCase()}`;
				}
			} catch {
				// Ignore malformed legacy URIs
			}
		}

		const hasOpenRegistration = getAllowedInstances().length === 0;
		const configuredViaUsernames =
			!process.env.ADMIN_HANDLES?.trim() && Boolean(process.env.ADMIN_USERNAMES?.trim());

		return configured.some((entry) => {
			const cleanEntry = entry.replace(/^@/, '');
			if (cleanEntry.includes('@')) {
				if (remoteFediverseHandle !== '' && cleanEntry === remoteFediverseHandle) {
					return true;
				}
				// Only match local handle when instance logins are restricted to avoid handle squatting
				return !hasOpenRegistration && cleanEntry === strippedHandle;
			}
			// Bare username matching is only allowed when explicitly set via ADMIN_USERNAMES or closed instances
			return (configuredViaUsernames || !hasOpenRegistration) && cleanEntry === normUser;
		});
	}

	if (process.env.SINGLE_USER_MODE !== '1') {
		return false;
	}

	// Explicit single-user self-hosted mode: first registered local account is admin
	const [firstAccount] = await db
		.select({ actorId: localAccounts.actorId })
		.from(localAccounts)
		.orderBy(asc(localAccounts.createdAt))
		.limit(1);

	return firstAccount?.actorId === actorId;
}
