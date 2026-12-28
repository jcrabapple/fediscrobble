import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import { clearActorObsession, getActorObsessions, setActorObsession } from '#lib/server/reports';

export const GET: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	const data = getActorObsessions(auth.actor.id, {
		includeHistory: true,
		includeFollowersOnly: true
	});
	return json(data, { headers: PRIVATE_NO_STORE });
};

export const PUT: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	const raw: unknown = await request.json().catch(() => null);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return json(
			{ error: 'Invalid JSON request body.' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}
	try {
		const active = setActorObsession(auth.actor.id, raw);
		return json({ active }, { headers: PRIVATE_NO_STORE });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Invalid obsession payload.' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}
};

export const DELETE: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	const result = clearActorObsession(auth.actor.id);
	return json(result, { headers: PRIVATE_NO_STORE });
};
