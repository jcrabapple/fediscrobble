import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LB_CORS_HEADERS, lbCorsPreflight } from '#lib/server/listenbrainz';
import { extractAuthToken, findAccountByScrobbleToken } from '#lib/server/scrobble';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

export const GET: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		return json(
			{ code: 401, message: 'Missing authorization token.', valid: false },
			{ status: 401, headers: LB_CORS_HEADERS }
		);
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		return json(
			{ code: 401, message: 'Token invalid.', valid: false },
			{ status: 401, headers: LB_CORS_HEADERS }
		);
	}

	return json(
		{
			code: 200,
			message: 'Token valid.',
			valid: true,
			user_name: match.account.username
		},
		{ headers: LB_CORS_HEADERS }
	);
};
