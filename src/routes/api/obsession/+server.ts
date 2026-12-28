import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { clearActorObsession, getActorObsessions, setActorObsession } from '#lib/server/reports';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

export const GET: RequestHandler = ({ locals }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: NO_STORE });
	}
	const data = getActorObsessions(locals.user.actor.id, {
		includeHistory: true,
		includeFollowersOnly: true
	});
	return json(data, { headers: NO_STORE });
};

export const PUT: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: NO_STORE });
	}
	const raw: unknown = await request.json().catch(() => null);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return json({ error: 'Invalid JSON request body.' }, { status: 400, headers: NO_STORE });
	}
	try {
		const active = setActorObsession(locals.user.actor.id, raw);
		return json({ active }, { headers: NO_STORE });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Invalid obsession payload.' },
			{ status: 400, headers: NO_STORE }
		);
	}
};

export const DELETE: RequestHandler = ({ locals }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: NO_STORE });
	}
	const result = clearActorObsession(locals.user.actor.id);
	return json(result, { headers: NO_STORE });
};
