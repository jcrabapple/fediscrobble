import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { destroySession } from '#lib/server/auth';
import { deleteLocalAccount } from '#lib/server/federation';

export const DELETE: RequestHandler = async ({ locals, request, cookies }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		confirmUsername?: unknown;
	} | null;

	const confirmUsername =
		typeof body?.confirmUsername === 'string' ? body.confirmUsername.trim().toLowerCase() : '';
	const actualUsername = locals.user.account.username.trim().toLowerCase();

	if (!confirmUsername || confirmUsername !== actualUsername) {
		error(400, `Type "${locals.user.account.username}" to confirm permanent account deletion.`);
	}

	await deleteLocalAccount({
		actorId: locals.user.actor.id,
		username: locals.user.account.username,
		instanceDomain: locals.user.account.instanceDomain,
		accessToken: locals.user.account.accessToken
	});

	await destroySession(cookies);

	return json({ deleted: true });
};
