import { timingSafeEqual } from 'node:crypto';
import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { mirrors } from '#lib/server/db/schema';
import {
	clearStreamingMirrorBackoff,
	encryptStreamingCredentials,
	exchangeSpotifyAuthCode,
	fetchSpotifyUserProfile,
	parseSpotifyOAuthCookie,
	SPOTIFY_OAUTH_COOKIE_NAME,
	syncActorStreamingMirror
} from '#lib/server/streaming';

function redirectWithError(message: string): never {
	const params = new URLSearchParams({
		tab: 'streaming',
		spotify_error: message
	});
	redirect(302, `/settings?${params.toString()}`);
}

export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	const cookieRaw = cookies.get(SPOTIFY_OAUTH_COOKIE_NAME);
	cookies.delete(SPOTIFY_OAUTH_COOKIE_NAME, { path: '/api/mirrors/spotify/callback' });

	if (!locals.user) {
		redirect(302, '/');
	}

	const oauthError = url.searchParams.get('error');
	if (oauthError) {
		if (oauthError === 'access_denied') {
			redirectWithError('Spotify authorization was cancelled.');
		}
		redirectWithError(`Spotify authorization failed (${oauthError}).`);
	}

	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	if (!code || !state) {
		redirectWithError('Missing Spotify authorization code or state.');
	}

	const payload = parseSpotifyOAuthCookie(cookieRaw);
	if (!payload) {
		redirectWithError('Spotify authorization session expired — please try connecting again.');
	}

	const stateMatches =
		Buffer.byteLength(payload.state) === Buffer.byteLength(state) &&
		timingSafeEqual(Buffer.from(payload.state), Buffer.from(state));
	if (!stateMatches || payload.actorId !== locals.user.actor.id) {
		redirectWithError('Spotify authorization state mismatch — please try connecting again.');
	}

	let tokens: Awaited<ReturnType<typeof exchangeSpotifyAuthCode>>;
	try {
		tokens = await exchangeSpotifyAuthCode({
			code,
			codeVerifier: payload.codeVerifier,
			redirectUri: payload.redirectUri
		});
	} catch (err) {
		redirectWithError(
			err instanceof Error ? err.message : 'Could not exchange Spotify authorization code.'
		);
	}

	let profile = { id: '', displayName: 'Spotify' };
	try {
		profile = await fetchSpotifyUserProfile(tokens.accessToken);
	} catch {
		// Fall back to default label if /v1/me is temporarily unavailable
	}

	let credentialsEnc: string;
	try {
		credentialsEnc = encryptStreamingCredentials({
			provider: 'spotify',
			accessToken: tokens.accessToken,
			refreshToken: tokens.refreshToken,
			expiresAt: tokens.expiresAt,
			scope: tokens.scope,
			accountName: profile.displayName
		});
	} catch (err) {
		redirectWithError(
			err instanceof Error ? err.message : 'Could not securely store Spotify credentials.'
		);
	}

	const [saved] = await db
		.insert(mirrors)
		.values({
			actorId: locals.user.actor.id,
			provider: 'spotify',
			handle: profile.displayName,
			did: profile.id,
			credentialsEnc,
			syncOutbound: false,
			syncInbound: true,
			enabled: true,
			lastError: null
		})
		.onConflictDoUpdate({
			target: [mirrors.actorId, mirrors.provider],
			set: {
				handle: profile.displayName,
				did: profile.id,
				credentialsEnc,
				syncOutbound: false,
				syncInbound: true,
				enabled: true,
				lastError: null
			}
		})
		.returning({ id: mirrors.id });

	clearStreamingMirrorBackoff(saved.id);

	// Best-effort initial sync so recent plays appear right away
	try {
		await syncActorStreamingMirror(locals.user.actor.id, 'spotify', { manual: true });
	} catch {
		// Errors are already persisted on mirrors.lastError and surfaced in Settings
	}

	redirect(302, '/settings?tab=streaming&spotify=connected');
};
