import { isHttpError, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import { updateAccountVisibility } from '#lib/server/visibility';

export const PATCH: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	const match = auth;

	const body = (await request.json().catch(() => null)) as {
		visibility?: string;
		require_follow_approval?: boolean;
	} | null;

	try {
		const result = await updateAccountVisibility({
			actorId: match.actor.id,
			username: match.account.username,
			visibility: body?.visibility,
			requireFollowApproval: body?.require_follow_approval,
			currentRequireFollowApproval: match.account.requireFollowApproval,
			broadcastUpdate: true
		});

		return json(
			{
				default_visibility: result.defaultVisibility,
				require_follow_approval: result.requireFollowApproval
			},
			{ headers: PRIVATE_NO_STORE }
		);
	} catch (err) {
		if (isHttpError(err)) {
			return json({ error: err.body.message }, { status: err.status, headers: PRIVATE_NO_STORE });
		}
		throw err;
	}
};
