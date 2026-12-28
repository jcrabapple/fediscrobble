import { json } from '@sveltejs/kit';
import { PRIVATE_NO_STORE } from './mobile';
import { clearActorObsession, getActorObsessions, setActorObsession } from './reports';

export function handleGetObsession(actorId: string): Response {
	const data = getActorObsessions(actorId, {
		includeHistory: true,
		includeFollowersOnly: true
	});
	return json(data, { headers: PRIVATE_NO_STORE });
}

export async function handlePutObsession(actorId: string, request: Request): Promise<Response> {
	const raw: unknown = await request.json().catch(() => null);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return json(
			{ error: 'Invalid JSON request body.' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}
	try {
		const active = setActorObsession(actorId, raw);
		return json({ active }, { headers: PRIVATE_NO_STORE });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Invalid obsession payload.' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}
}

export function handleDeleteObsession(actorId: string): Response {
	const result = clearActorObsession(actorId);
	return json(result, { headers: PRIVATE_NO_STORE });
}
