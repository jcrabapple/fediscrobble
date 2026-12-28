import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import { handleExportArchive } from '#lib/server/export-api';

export const GET: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	return handleExportArchive({
		actorId: auth.actor.id,
		username: auth.account.username,
		url,
		includeActivityStreams: false
	});
};
