import { error } from '@sveltejs/kit';
import { extractAuthToken, findAccountByScrobbleToken } from './scrobble';

export const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function requireMobileAuth(request: Request, url: URL) {
	const token = extractAuthToken(request, url);
	if (!token) {
		error(401, 'Missing authorization token');
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		error(401, 'Invalid authorization token');
	}

	return {
		token,
		actor: match.actor,
		account: match.account
	};
}
