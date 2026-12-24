import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { startFediverseOAuthLogin } from '#lib/server/auth';
import { getPublicOrigin } from '#lib/server/federation';

export const POST: RequestHandler = async ({ request, url, cookies }) => {
	const formData = await request.formData();
	const raw = formData.get('handle');
	const rawHandle = typeof raw === 'string' ? raw : '';

	const result = await startFediverseOAuthLogin({
		rawHandle,
		url,
		publicOrigin: getPublicOrigin(url.origin),
		cookies
	});

	if (!result.ok) {
		error(result.status, result.message);
	}

	return new Response(null, {
		status: 302,
		headers: {
			Location: result.authUrl
		}
	});
};
