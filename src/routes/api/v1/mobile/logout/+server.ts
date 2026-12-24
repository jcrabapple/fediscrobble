import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { revokeDeviceApiToken } from '#lib/server/auth';
import { PRIVATE_NO_STORE, requireMobileAuth } from '#lib/server/mobile';

export const POST: RequestHandler = async ({ request, url }) => {
	const { token } = await requireMobileAuth(request, url);

	await revokeDeviceApiToken(token);
	return json({ ok: true }, { headers: PRIVATE_NO_STORE });
};
