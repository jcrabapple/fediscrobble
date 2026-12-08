import { error, json } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { apFollows } from '#lib/server/db/schema';
import { followActorByHandleOrUri } from '#lib/server/federation';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as { target?: string } | null;
	if (!body?.target?.trim()) {
		error(400, 'target handle or actor URL is required');
	}

	try {
		const res = await followActorByHandleOrUri(
			locals.user.actor.id,
			locals.user.account.username,
			body.target
		);
		return json(res);
	} catch (err) {
		error(400, err instanceof Error ? err.message : 'Follow failed');
	}
};

export const DELETE: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as { followId?: string } | null;
	if (!body?.followId) {
		error(400, 'followId is required');
	}

	await db
		.delete(apFollows)
		.where(
			and(eq(apFollows.id, body.followId), eq(apFollows.followerActorId, locals.user.actor.id))
		);

	return json({ status: 'removed' });
};
