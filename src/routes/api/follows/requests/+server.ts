import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { approveFollowerRequest, rejectOrRemoveFollower } from '#lib/server/federation';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as { followId?: string } | null;
	if (!body?.followId) {
		error(400, 'followId is required');
	}

	const res = await approveFollowerRequest(
		locals.user.actor.id,
		locals.user.account.username,
		body.followId
	);
	if (res.status === 'not_found') {
		error(404, 'Follow request not found');
	}

	return json(res);
};

export const DELETE: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as { followId?: string } | null;
	if (!body?.followId) {
		error(400, 'followId is required');
	}

	const res = await rejectOrRemoveFollower(
		locals.user.actor.id,
		locals.user.account.username,
		body.followId
	);
	if (res.status === 'not_found') {
		error(404, 'Follower not found');
	}

	return json(res);
};
