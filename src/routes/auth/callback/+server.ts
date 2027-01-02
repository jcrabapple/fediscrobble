import { timingSafeEqual } from 'node:crypto';
import { redirect } from '@sveltejs/kit';
import { and, eq, or } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { buildMobileErrorRedirectUrl, type OAuthErrorCode } from '#lib/mobile-auth';
import {
	OAUTH_SCOPES,
	OAUTH_STATE_COOKIE_NAME,
	consumeOAuthState,
	consumeOAuthStateForError,
	createMobileAuthCode,
	createSession,
	ensureOAuthApp,
	isAllowedMobileRedirectUri,
	isInstanceAllowed,
	sanitizeAvatarUrl,
	sanitizeUsername,
	setAuthErrorFlash
} from '#lib/server/auth';
import { encryptSecret } from '#lib/server/crypto';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import { isPrivateHost, safePublicFetch } from '#lib/server/url';

interface MastodonAccount {
	id?: string;
	username?: string;
	acct?: string;
	display_name?: string;
	avatar?: string;
	url?: string;
	note?: string;
}

interface NativeCallbackContext {
	mobileRedirectUri?: string | null;
	mobileState?: string | null;
}

async function validateActorUrlForInstance(
	rawUrl: string | undefined,
	instanceDomain: string,
	username: string
): Promise<string | null> {
	const fallback = `https://${instanceDomain}/@${encodeURIComponent(username)}`;
	if (!rawUrl || typeof rawUrl !== 'string') return fallback;
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		return fallback;
	}
	if (parsed.protocol !== 'https:') return null;
	const profileHost = parsed.host.toLowerCase().replace(/\.+$/, '');
	if (profileHost === instanceDomain) {
		return parsed.href;
	}
	// Support split-domain WebFinger (LOCAL_DOMAIN !== WEB_DOMAIN) when WebFinger confirms the same self host
	if (isPrivateHost(profileHost) || !isInstanceAllowed(profileHost)) {
		return null;
	}
	try {
		const wfUrl = `https://${profileHost}/.well-known/webfinger?resource=acct:${encodeURIComponent(username.toLowerCase())}@${encodeURIComponent(profileHost)}`;
		const wfResp = await safePublicFetch(
			wfUrl,
			{
				headers: { Accept: 'application/jrd+json, application/json' },
				signal: AbortSignal.timeout(4000)
			},
			3
		);
		if (!wfResp.ok) {
			await wfResp.body?.cancel().catch(() => {});
			return null;
		}
		const jrd = (await wfResp.json()) as {
			links?: Array<{ rel?: string; type?: string; href?: string }>;
		};
		const matchesInstance = jrd.links?.some((l) => {
			if (l.rel !== 'self' || typeof l.href !== 'string') return false;
			if (l.type && !l.type.includes('activity+json') && !l.type.includes('ld+json')) return false;
			try {
				const selfParsed = new URL(l.href);
				return (
					selfParsed.protocol === 'https:' &&
					selfParsed.host.toLowerCase().replace(/\.+$/, '') === instanceDomain
				);
			} catch {
				return false;
			}
		});
		return matchesInstance ? parsed.href : null;
	} catch {
		return null;
	}
}

async function recoverNativeContext(
	...candidateStates: Array<string | null | undefined>
): Promise<NativeCallbackContext | undefined> {
	const seen = new Set<string>();
	for (const candidate of candidateStates) {
		const trimmed = candidate?.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		const record = await consumeOAuthStateForError(trimmed);
		if (record) {
			return {
				mobileRedirectUri: record.mobileRedirectUri,
				mobileState: record.mobileState
			};
		}
	}
	return undefined;
}

export const GET: RequestHandler = async ({ url, cookies }) => {
	const isDevLoopback =
		process.env.NODE_ENV !== 'production' &&
		(url.hostname === 'localhost' || url.hostname === '127.0.0.1');
	const publicOrigin = getPublicOrigin(url.origin);
	const effectiveOrigin = isDevLoopback ? url.origin : publicOrigin;
	const isSecure = effectiveOrigin.startsWith('https://') || url.protocol === 'https:';

	function failCallback(
		message: string,
		options?: {
			errorCode?: OAuthErrorCode;
			nativeContext?: NativeCallbackContext;
			nativeDescription?: string;
		}
	): never {
		cookies.delete(OAUTH_STATE_COOKIE_NAME, { path: '/auth/callback' });
		const mobileRedirectUri = options?.nativeContext?.mobileRedirectUri?.trim();
		if (mobileRedirectUri && isAllowedMobileRedirectUri(mobileRedirectUri)) {
			const errorCode = options?.errorCode ?? 'server_error';
			const description = options?.nativeDescription ?? message;
			const target = buildMobileErrorRedirectUrl(
				mobileRedirectUri,
				errorCode,
				description,
				options?.nativeContext?.mobileState
			);
			redirect(302, target, { external: true });
		}
		setAuthErrorFlash(cookies, message, isSecure);
		redirect(302, '/#join');
	}

	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const oauthError = url.searchParams.get('error');
	const cookieState = cookies.get(OAUTH_STATE_COOKIE_NAME);

	if (oauthError === 'access_denied') {
		const nativeContext = await recoverNativeContext(cookieState, state);
		failCallback('Sign-in was cancelled on your Fediverse instance — please try again.', {
			errorCode: 'access_denied',
			nativeContext
		});
	}

	if (!code || !state) {
		const nativeContext = await recoverNativeContext(cookieState, state);
		if (oauthError === 'temporarily_unavailable') {
			failCallback('Your Fediverse instance is temporarily unavailable — please try again.', {
				errorCode: 'temporarily_unavailable',
				nativeContext
			});
		}
		failCallback('Missing OAuth code or state — please try signing in again.', {
			errorCode: 'invalid_request',
			nativeContext
		});
	}

	cookies.delete(OAUTH_STATE_COOKIE_NAME, { path: '/auth/callback' });
	const stateMatches =
		typeof cookieState === 'string' &&
		Buffer.byteLength(cookieState) === Buffer.byteLength(state) &&
		timingSafeEqual(Buffer.from(cookieState), Buffer.from(state));
	if (!stateMatches) {
		const nativeContext = await recoverNativeContext(cookieState, state);
		failCallback('OAuth state mismatch — please try signing in again.', {
			errorCode: 'invalid_request',
			nativeContext
		});
	}

	const oauthState = await consumeOAuthState(state);
	if (!oauthState) {
		const nativeContext = await recoverNativeContext(state);
		failCallback('Invalid or expired OAuth state — please try signing in again.', {
			errorCode: 'invalid_request',
			nativeContext
		});
	}

	const nativeContext: NativeCallbackContext = {
		mobileRedirectUri: oauthState.mobileRedirectUri,
		mobileState: oauthState.mobileState
	};

	const { instanceDomain, redirectUri } = oauthState;
	if (!isInstanceAllowed(instanceDomain) || isPrivateHost(instanceDomain)) {
		failCallback(`Logins from ${instanceDomain} are not allowed.`, {
			errorCode: 'access_denied',
			nativeContext,
			nativeDescription: 'Logins from that Fediverse instance are not allowed.'
		});
	}

	let app: Awaited<ReturnType<typeof ensureOAuthApp>>;
	try {
		app = await ensureOAuthApp(instanceDomain, redirectUri, publicOrigin);
	} catch (err) {
		failCallback(
			err instanceof Error ? err.message : `Could not reach ${instanceDomain} to complete sign-in.`,
			{
				errorCode: 'temporarily_unavailable',
				nativeContext,
				nativeDescription:
					'Could not reach your Fediverse instance to complete sign-in. Please try again.'
			}
		);
	}

	let tokenResp: Response;
	try {
		tokenResp = await safePublicFetch(
			`https://${instanceDomain}/oauth/token`,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					client_id: app.clientId,
					client_secret: app.clientSecret,
					redirect_uri: redirectUri,
					grant_type: 'authorization_code',
					code,
					scope: OAUTH_SCOPES
				})
			},
			0
		);
	} catch {
		failCallback(`OAuth token exchange failed on ${instanceDomain}.`, {
			errorCode: 'temporarily_unavailable',
			nativeContext,
			nativeDescription: 'OAuth token exchange failed on your Fediverse instance. Please try again.'
		});
	}

	if (!tokenResp.ok) {
		failCallback(`OAuth token exchange failed on ${instanceDomain}.`, {
			errorCode: tokenResp.status >= 500 ? 'temporarily_unavailable' : 'server_error',
			nativeContext,
			nativeDescription: 'OAuth token exchange failed on your Fediverse instance. Please try again.'
		});
	}

	let tokenData: { access_token?: string };
	try {
		tokenData = (await tokenResp.json()) as { access_token?: string };
	} catch {
		failCallback(`Invalid OAuth access token from ${instanceDomain}.`, {
			errorCode: 'server_error',
			nativeContext,
			nativeDescription: 'Received an invalid OAuth token response from your Fediverse instance.'
		});
	}
	if (typeof tokenData.access_token !== 'string' || !tokenData.access_token.trim()) {
		failCallback(`Invalid OAuth access token from ${instanceDomain}.`, {
			errorCode: 'server_error',
			nativeContext,
			nativeDescription: 'Received an invalid OAuth token response from your Fediverse instance.'
		});
	}

	let credResp: Response;
	try {
		credResp = await safePublicFetch(
			`https://${instanceDomain}/api/v1/accounts/verify_credentials`,
			{
				headers: { Authorization: `Bearer ${tokenData.access_token}` }
			},
			0
		);
	} catch {
		failCallback(`Failed to verify account credentials on ${instanceDomain}.`, {
			errorCode: 'temporarily_unavailable',
			nativeContext,
			nativeDescription:
				'Failed to verify your account credentials on your Fediverse instance. Please try again.'
		});
	}

	if (!credResp.ok) {
		failCallback(`Failed to verify account credentials on ${instanceDomain}.`, {
			errorCode: credResp.status >= 500 ? 'temporarily_unavailable' : 'server_error',
			nativeContext,
			nativeDescription:
				'Failed to verify your account credentials on your Fediverse instance. Please try again.'
		});
	}

	let profile: MastodonAccount;
	try {
		profile = (await credResp.json()) as MastodonAccount;
	} catch {
		failCallback(`Failed to verify account credentials on ${instanceDomain}.`, {
			errorCode: 'server_error',
			nativeContext,
			nativeDescription: 'Failed to verify your account credentials on your Fediverse instance.'
		});
	}
	if (typeof profile.username !== 'string' || !profile.username.trim()) {
		failCallback(`Account profile from ${instanceDomain} is missing a username.`, {
			errorCode: 'server_error',
			nativeContext,
			nativeDescription: 'Your Fediverse instance returned an account profile without a username.'
		});
	}

	const mastodonAccountId =
		typeof profile.id === 'string' && profile.id.trim() ? profile.id.trim() : null;
	const mastodonActorUri = await validateActorUrlForInstance(
		profile.url,
		instanceDomain,
		profile.username
	);
	if (!mastodonActorUri) {
		failCallback(`OAuth profile URL hostname does not match ${instanceDomain}.`, {
			errorCode: 'server_error',
			nativeContext,
			nativeDescription: 'Your Fediverse instance returned an invalid profile URL.'
		});
	}
	const avatarUrl = sanitizeAvatarUrl(profile.avatar);
	const encryptedToken = encryptSecret(tokenData.access_token);
	const localDomain = new URL(publicOrigin).host;

	// Strictly scope lookup to `instanceDomain` to prevent cross-instance profile.url spoofing
	const matchCondition = mastodonAccountId
		? and(
				eq(localAccounts.instanceDomain, instanceDomain),
				or(
					eq(localAccounts.mastodonAccountId, mastodonAccountId),
					eq(localAccounts.mastodonActorUri, mastodonActorUri)
				)
			)
		: and(
				eq(localAccounts.instanceDomain, instanceDomain),
				eq(localAccounts.mastodonActorUri, mastodonActorUri)
			);

	const [existingAccount] = await db.select().from(localAccounts).where(matchCondition).limit(1);

	let actorId: string;

	if (existingAccount) {
		actorId = existingAccount.actorId;
		const localUri = `${publicOrigin}/users/${encodeURIComponent(existingAccount.username)}`;
		db.transaction((tx) => {
			tx.update(actors)
				.set({
					uri: localUri,
					handle: `@${existingAccount.username}@${localDomain}`,
					displayName: profile.display_name || existingAccount.username,
					avatarUrl,
					inboxUri: `${localUri}/inbox`,
					sharedInboxUri: `${publicOrigin}/inbox`,
					updatedAt: new Date()
				})
				.where(eq(actors.id, actorId))
				.run();
			tx.update(localAccounts)
				.set({
					mastodonAccountId: mastodonAccountId ?? existingAccount.mastodonAccountId,
					mastodonActorUri,
					accessToken: encryptedToken
				})
				.where(eq(localAccounts.actorId, actorId))
				.run();
		});
	} else {
		actorId = db.transaction((tx) => {
			const baseUser = sanitizeUsername(profile.username!);
			const domainSlug = sanitizeUsername(instanceDomain.replace(/\./g, '_'));
			let candidate = baseUser;
			let attempt = 0;

			while (true) {
				const taken = tx
					.select({ username: localAccounts.username })
					.from(localAccounts)
					.where(eq(localAccounts.username, candidate))
					.limit(1)
					.get();
				if (!taken) break;
				attempt += 1;
				candidate =
					attempt === 1
						? sanitizeUsername(`${baseUser}_${domainSlug}`)
						: sanitizeUsername(`${baseUser}_${domainSlug}_${attempt}`);
			}

			const localUri = `${publicOrigin}/users/${encodeURIComponent(candidate)}`;
			const insertedActor = tx
				.insert(actors)
				.values({
					uri: localUri,
					handle: `@${candidate}@${localDomain}`,
					displayName: profile.display_name || candidate,
					summary: `Music scrobbler for @${profile.username}@${instanceDomain}`,
					avatarUrl,
					isLocal: true,
					inboxUri: `${localUri}/inbox`,
					sharedInboxUri: `${publicOrigin}/inbox`
				})
				.returning({ id: actors.id })
				.get();

			tx.insert(localAccounts)
				.values({
					actorId: insertedActor.id,
					username: candidate,
					instanceDomain,
					mastodonAccountId,
					mastodonActorUri,
					accessToken: encryptedToken
				})
				.run();

			return insertedActor.id;
		});
	}

	await createSession(actorId, cookies, isSecure);

	if (
		oauthState.mobileRedirectUri &&
		oauthState.mobileCodeChallenge &&
		oauthState.mobileState &&
		isAllowedMobileRedirectUri(oauthState.mobileRedirectUri)
	) {
		const mobileCode = await createMobileAuthCode(
			actorId,
			oauthState.mobileCodeChallenge,
			oauthState.mobileRedirectUri
		);
		const target = `${oauthState.mobileRedirectUri}?code=${encodeURIComponent(mobileCode)}&state=${encodeURIComponent(oauthState.mobileState)}`;
		redirect(302, target, { external: true });
	}

	redirect(302, '/');
};
