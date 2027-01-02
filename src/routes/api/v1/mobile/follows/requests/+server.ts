import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { approveFollowerRequest, rejectOrRemoveFollower } from '#lib/server/federation';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';

export const POST: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}

	const body = (await request.json().catch(() => null)) as {
		follow_id?: string;
		followId?: string;
	} | null;
	const followId = (body?.follow_id ?? body?.followId ?? '').trim();
	if (!followId) {
		return json({ error: 'follow_id is required' }, { status: 400, headers: PRIVATE_NO_STORE });
	}

	const res = await approveFollowerRequest(auth.actor.id, auth.account.username, followId);
	if (res.status === 'not_found') {
		return json({ error: 'Follow request not found' }, { status: 404, headers: PRIVATE_NO_STORE });
	}
	return json(res, { headers: PRIVATE_NO_STORE });
};

export const DELETE: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}

	const body = (await request.json().catch(() => null)) as {
		follow_id?: string;
		followId?: string;
	} | null;
	const followId = (body?.follow_id ?? body?.followId ?? '').trim();
	if (!followId) {
		return json({ error: 'follow_id is required' }, { status: 400, headers: PRIVATE_NO_STORE });
	}

	const res = await rejectOrRemoveFollower(auth.actor.id, auth.account.username, followId);
	if (res.status === 'not_found') {
		return json({ error: 'Follower not found' }, { status: 404, headers: PRIVATE_NO_STORE });
	}
	return json(res, { headers: PRIVATE_NO_STORE });
};
