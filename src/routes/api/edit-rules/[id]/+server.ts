import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	EDIT_RULE_NO_STORE,
	handleDeleteEditRule,
	handleUpdateEditRule
} from '#lib/server/edit-rule-api';

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.user) {
		return json(
			{ error: 'Authentication required.' },
			{ status: 401, headers: EDIT_RULE_NO_STORE }
		);
	}
	return handleUpdateEditRule(locals.user.actor.id, params.id ?? '', request);
};

export const DELETE: RequestHandler = ({ locals, params }) => {
	if (!locals.user) {
		return json(
			{ error: 'Authentication required.' },
			{ status: 401, headers: EDIT_RULE_NO_STORE }
		);
	}
	return handleDeleteEditRule(locals.user.actor.id, params.id ?? '');
};
