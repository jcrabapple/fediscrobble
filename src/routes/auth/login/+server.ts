import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { prepareMastodonOAuthLogin } from '#lib/server/auth';

export const POST: RequestHandler = async ({ request, url, cookies }) => {
	const formData = await request.formData();
	const raw = formData.get('handle');
	const rawHandle = typeof raw === 'string' ? raw : '';

	const result = await prepareMastodonOAuthLogin({ rawHandle, url, cookies });
	if (!result.ok) {
		error(result.status, result.error);
	}

	return new Response(null, {
		status: 302,
		headers: {
			Location: result.authorizeUrl
		}
	});
};
