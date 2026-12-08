import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createOAuthState, ensureOAuthApp, normalizeInstanceDomain } from '#lib/server/auth';
import { getPublicOrigin } from '#lib/server/federation';

export const POST: RequestHandler = async ({ request, url }) => {
	const formData = await request.formData();
	const raw = formData.get('handle');
	const rawHandle = typeof raw === 'string' ? raw : '';

	let instanceDomain: string;
	try {
		instanceDomain = normalizeInstanceDomain(rawHandle);
	} catch (err) {
		error(400, err instanceof Error ? err.message : 'Invalid handle');
	}

	const origin =
		url.hostname === 'localhost' || url.hostname === '127.0.0.1'
			? url.origin
			: getPublicOrigin(url.origin);
	const redirectUri = `${origin}/auth/callback`;

	const app = await ensureOAuthApp(instanceDomain, redirectUri);
	const state = await createOAuthState(instanceDomain, redirectUri);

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
