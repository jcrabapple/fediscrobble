import type { RequestHandler } from './$types';
import { lbCorsPreflight, lbJson } from '#lib/server/listenbrainz';
import { extractAuthToken, findAccountByScrobbleToken } from '#lib/server/scrobble';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

export const GET: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		return lbJson({ code: 401, message: 'Missing authorization token.', valid: false }, 401);
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		return lbJson({ code: 401, message: 'Token invalid.', valid: false }, 401);
	}

	return lbJson({
		code: 200,
		message: 'Token valid.',
		valid: true,
		user_name: match.account.username
	});
};
