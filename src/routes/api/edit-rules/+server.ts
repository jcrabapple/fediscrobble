import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	EDIT_RULE_NO_STORE,
	handleCreateEditRule,
	handleListEditRules
} from '#lib/server/edit-rule-api';

export const GET: RequestHandler = ({ locals }) => {
	if (!locals.user) {
		return json(
			{ error: 'Authentication required.' },
			{ status: 401, headers: EDIT_RULE_NO_STORE }
		);
	}
	return handleListEditRules(locals.user.actor.id);
};

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		return json(
			{ error: 'Authentication required.' },
			{ status: 401, headers: EDIT_RULE_NO_STORE }
		);
	}
	return handleCreateEditRule(locals.user.actor.id, request);
};
