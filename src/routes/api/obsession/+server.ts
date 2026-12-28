import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE } from '#lib/server/mobile';
import {
	handleDeleteObsession,
	handleGetObsession,
	handlePutObsession
} from '#lib/server/obsession-api';

export const GET: RequestHandler = ({ locals }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: PRIVATE_NO_STORE });
	}
	return handleGetObsession(locals.user.actor.id);
};

export const PUT: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: PRIVATE_NO_STORE });
	}
	return handlePutObsession(locals.user.actor.id, request);
};

export const DELETE: RequestHandler = ({ locals }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: PRIVATE_NO_STORE });
	}
	return handleDeleteObsession(locals.user.actor.id);
};
