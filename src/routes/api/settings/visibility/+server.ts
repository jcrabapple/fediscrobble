import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { updateAccountVisibility } from '#lib/server/visibility';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		visibility?: string;
		requireFollowApproval?: boolean;
	} | null;

	const result = await updateAccountVisibility({
		actorId: locals.user.actor.id,
		visibility: body?.visibility,
		requireFollowApproval: body?.requireFollowApproval,
		currentRequireFollowApproval: locals.user.account.requireFollowApproval,
		broadcastUpdate: false
	});

	return json(result);
};
