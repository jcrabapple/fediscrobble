import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { BULK_NO_STORE, handleBulkEdit } from '#lib/server/scrobble-bulk-api';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: BULK_NO_STORE });
	}
	return handleBulkEdit(locals.user.actor.id, request);
};
