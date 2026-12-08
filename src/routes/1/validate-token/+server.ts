import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { extractAuthToken, findAccountByScrobbleToken } from '#lib/server/scrobble';

export const trailingSlash = 'ignore';

export const GET: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		return json(
			{ code: 401, message: 'Missing authorization token.', valid: false },
			{ status: 401 }
		);
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		return json({ code: 401, message: 'Token invalid.', valid: false }, { status: 401 });
	}

	return json({
		code: 200,
		message: 'Token valid.',
		valid: true,
		user_name: match.account.username
	});
};
