import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { followActorByHandleOrUri, unfollowByFollowId } from '#lib/server/federation';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';

export const POST: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}

	const body = (await request.json().catch(() => null)) as { target?: string } | null;
	const target = body?.target?.trim() ?? '';
	if (!target) {
		return json(
			{ error: 'target handle or actor URL is required' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}

	try {
		const res = await followActorByHandleOrUri(auth.actor.id, auth.account.username, target);
		return json(res, { headers: PRIVATE_NO_STORE });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Follow failed' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}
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

	await unfollowByFollowId(auth.actor.id, auth.account.username, followId);
	return json({ status: 'removed' }, { headers: PRIVATE_NO_STORE });
};
