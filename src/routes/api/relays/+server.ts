import { error, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { relaySubscriptions } from '#lib/server/db/schema';
import { subscribeMusicRelay } from '#lib/server/federation';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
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

	const body = (await request.json().catch(() => null)) as { id?: string } | null;
	if (!body?.id) {
		error(400, 'id is required');
	}

	await db.delete(relaySubscriptions).where(eq(relaySubscriptions.id, body.id));
	return json({ status: 'removed' });
};
