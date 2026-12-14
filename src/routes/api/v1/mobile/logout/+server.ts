import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { revokeDeviceApiToken } from '#lib/server/auth';
import { extractAuthToken, findAccountByScrobbleToken } from '#lib/server/scrobble';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };

export const POST: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		error(401, 'Missing authorization token');
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		error(401, 'Invalid authorization token');
	}

	await revokeDeviceApiToken(token);
	return json({ ok: true }, { headers: PRIVATE_NO_STORE });
};
