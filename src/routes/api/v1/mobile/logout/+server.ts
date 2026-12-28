import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { revokeDeviceApiToken } from '#lib/server/auth';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';

export const POST: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}

	await revokeDeviceApiToken(auth.token);
	return json({ ok: true }, { headers: PRIVATE_NO_STORE });
};
