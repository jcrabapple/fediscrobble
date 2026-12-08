import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isInstanceAdmin } from '#lib/server/auth';
import { subscribeMusicRelay, unsubscribeMusicRelay } from '#lib/server/federation';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const admin = await isInstanceAdmin(
		locals.user.actor.id,
		locals.user.account.username,
		locals.user.actor.handle
	);
	if (!admin) {
		error(403, 'Instance administrator permissions are required to manage relays');
	}

	const body = (await request.json().catch(() => null)) as { relayUri?: string } | null;
	if (!body?.relayUri?.trim()) {
		error(400, 'relayUri is required');
	}

	try {
		const res = await subscribeMusicRelay(locals.user.account.username, body.relayUri);
		return json(res);
	} catch (err) {
		error(400, err instanceof Error ? err.message : 'Failed to subscribe to relay');
	}
};

export const DELETE: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const admin = await isInstanceAdmin(
		locals.user.actor.id,
		locals.user.account.username,
		locals.user.actor.handle
	);
	if (!admin) {
		error(403, 'Instance administrator permissions are required to manage relays');
	}

	const body = (await request.json().catch(() => null)) as { id?: string } | null;
	if (!body?.id) {
		error(400, 'id is required');
	}

	await unsubscribeMusicRelay(locals.user.account.username, body.id);
	return json({ status: 'removed' });
};
