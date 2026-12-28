import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { EDIT_RULE_NO_STORE, handleApplyEditRules } from '#lib/server/edit-rule-api';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		return json(
			{ error: 'Authentication required.' },
			{ status: 401, headers: EDIT_RULE_NO_STORE }
		);
	}
	return handleApplyEditRules(locals.user.actor.id, request);
};
