import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import { handleDeleteEditRule, handleUpdateEditRule } from '#lib/server/edit-rule-api';

export const PATCH: RequestHandler = async ({ params, request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	return handleUpdateEditRule(auth.actor.id, params.id ?? '', request);
};

export const DELETE: RequestHandler = async ({ params, request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	return handleDeleteEditRule(auth.actor.id, params.id ?? '');
};
