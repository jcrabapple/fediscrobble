import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getPublicOrigin } from '#lib/server/federation';
import {
	createSpotifyAuthFlow,
	isSpotifyConfigured,
	SPOTIFY_OAUTH_COOKIE_NAME
} from '#lib/server/streaming';

export const GET: RequestHandler = ({ locals, url, cookies }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	if (!isSpotifyConfigured()) {
		error(503, 'Spotify OAuth is not configured on this server');
	}

	const isDevLoopback =
		process.env.NODE_ENV !== 'production' &&
		(url.hostname === 'localhost' || url.hostname === '127.0.0.1');
	const effectiveOrigin = isDevLoopback ? url.origin : getPublicOrigin(url.origin);
	const isSecure = effectiveOrigin.startsWith('https://') || url.protocol === 'https:';
	const redirectUri = `${effectiveOrigin}/api/mirrors/spotify/callback`;

	let flow: ReturnType<typeof createSpotifyAuthFlow>;
	try {
		flow = createSpotifyAuthFlow({
			actorId: locals.user.actor.id,
			redirectUri
		});
	} catch (err) {
		error(500, err instanceof Error ? err.message : 'Could not start Spotify OAuth');
	}

	cookies.set(SPOTIFY_OAUTH_COOKIE_NAME, flow.encryptedCookie, {
		path: '/api/mirrors/spotify/callback',
		httpOnly: true,
		sameSite: 'lax',
		secure: isSecure,
		maxAge: 600
	});

	return new Response(null, {
		status: 302,
		headers: {
			Location: flow.authorizeUrl,
			'Cache-Control': 'private, no-store'
		}
	});
};
