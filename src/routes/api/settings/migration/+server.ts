import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	cancelAccountMove,
	initiateAccountMove,
	setActorAlsoKnownAs
} from '#lib/server/federation';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		action?: 'set_aka' | 'move' | 'cancel_move';
		alsoKnownAs?: string[];
		targetUri?: string;
	} | null;

	if (!body?.action) {
		error(400, 'action must be set_aka, move, or cancel_move');
	}

	try {
		if (body.action === 'set_aka') {
			const uris = Array.isArray(body.alsoKnownAs) ? body.alsoKnownAs : [];
			const saved = await setActorAlsoKnownAs(locals.user.actor.id, uris);
			return json({ status: 'ok', alsoKnownAs: saved });
		}

		if (body.action === 'move') {
			if (!body.targetUri?.trim()) {
				error(400, 'targetUri is required');
			}
			const result = await initiateAccountMove(
				locals.user.actor.id,
				locals.user.account.username,
				body.targetUri
			);
			return json({ status: 'ok', ...result });
		}

		if (body.action === 'cancel_move') {
			await cancelAccountMove(locals.user.actor.id);
			return json({ status: 'ok', movedToUri: null });
		}

		error(400, 'Unsupported migration action');
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err) throw err;
		error(400, err instanceof Error ? err.message : 'Migration request failed');
	}
};
