import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE } from '#lib/server/mobile';
import { handleAddTags, handleDeleteTag, handleGetTags } from '#lib/server/tag-api';

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: PRIVATE_NO_STORE });
	}
	return handleGetTags(locals.user.actor.id, url);
};

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: PRIVATE_NO_STORE });
	}
	return handleAddTags(locals.user.actor.id, request);
};

export const DELETE: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: PRIVATE_NO_STORE });
	}
	return handleDeleteTag(locals.user.actor.id, request);
};
