import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { importAtProtoFriendPlays, syncActorAtProtoMirror } from '#lib/server/atproto';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => ({}))) as {
		friendHandle?: string;
		pdsUrl?: string;
	};

	try {
		if (body.friendHandle?.trim()) {
			const res = await importAtProtoFriendPlays(
				locals.user.actor.id,
				body.friendHandle,
				body.pdsUrl
			);
			return json({ status: 'ok', mode: 'friend', ...res });
		}

		const res = await syncActorAtProtoMirror(locals.user.actor.id);
		return json({ status: 'ok', mode: 'self', ...res });
	} catch (err) {
		error(400, err instanceof Error ? err.message : 'ATProto sync failed');
	}
};
