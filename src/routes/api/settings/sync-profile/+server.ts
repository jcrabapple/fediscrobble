import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { syncLocalActorFromMastodon } from '#lib/server/auth';
import { broadcastActorUpdate } from '#lib/server/federation';

export const POST: RequestHandler = async ({ locals }) => {
	if (!locals.user) {
		error(401, 'Sign in first');
	}

	const synced = await syncLocalActorFromMastodon({
		actorId: locals.user.actor.id,
		username: locals.user.account.username,
		instanceDomain: locals.user.account.instanceDomain,
		accessToken: locals.user.account.accessToken
	});

	if (!synced) {
		error(502, `Could not refresh profile from ${locals.user.account.instanceDomain}`);
	}

	void broadcastActorUpdate(locals.user.account.username);

	return json({
		ok: true,
		displayName: synced.displayName,
		avatarUrl: synced.avatarUrl
	});
};
