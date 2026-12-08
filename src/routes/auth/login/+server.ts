import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	OAUTH_STATE_COOKIE_NAME,
	createOAuthState,
	ensureOAuthApp,
	normalizeInstanceDomain
} from '#lib/server/auth';
import { getPublicOrigin } from '#lib/server/federation';

export const POST: RequestHandler = async ({ request, url, cookies }) => {
	const formData = await request.formData();
	const raw = formData.get('handle');
	const rawHandle = typeof raw === 'string' ? raw : '';

	let instanceDomain: string;
	try {
		instanceDomain = normalizeInstanceDomain(rawHandle);
	} catch (err) {
		error(400, err instanceof Error ? err.message : 'Invalid handle');
	}

	const isDevLoopback =
		process.env.NODE_ENV !== 'production' &&
		(url.hostname === 'localhost' || url.hostname === '127.0.0.1');
	const origin = isDevLoopback ? url.origin : getPublicOrigin(url.origin);
	const redirectUri = `${origin}/auth/callback`;

	let app: Awaited<ReturnType<typeof ensureOAuthApp>>;
	try {
		app = await ensureOAuthApp(instanceDomain, redirectUri, origin);
	} catch (err) {
		error(502, err instanceof Error ? err.message : `Could not reach ${instanceDomain}`);
	}

	const state = await createOAuthState(instanceDomain, redirectUri);
	const isSecure = origin.startsWith('https://') || url.protocol === 'https:';

	cookies?.set(OAUTH_STATE_COOKIE_NAME, state, {
		path: '/auth/callback',
		httpOnly: true,
		sameSite: 'lax',
		secure: isSecure,
		maxAge: 600
	});

	const authUrl = new URL(`https://${instanceDomain}/oauth/authorize`);
	authUrl.searchParams.set('client_id', app.clientId);
	authUrl.searchParams.set('scope', 'read:accounts read:follows write:statuses');
	authUrl.searchParams.set('redirect_uri', redirectUri);
	authUrl.searchParams.set('response_type', 'code');
	authUrl.searchParams.set('state', state);

	return new Response(null, {
		status: 302,
		headers: {
			Location: authUrl.toString()
		}
	});
};
