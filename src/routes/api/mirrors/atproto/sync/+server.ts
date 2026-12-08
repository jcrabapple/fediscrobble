import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { importAtProtoFriendPlays, syncActorAtProtoMirror } from '#lib/server/atproto';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	const friendHandle =
		rawBody && typeof rawBody.friendHandle === 'string' ? rawBody.friendHandle.trim() : '';

	try {
		if (friendHandle) {
			const res = await importAtProtoFriendPlays(locals.user.actor.id, friendHandle);
			return json({ status: 'ok', mode: 'friend', ...res });
		}

		const res = await syncActorAtProtoMirror(locals.user.actor.id);
		return json({ status: 'ok', mode: 'self', ...res });
	} catch (err) {
		error(400, err instanceof Error ? err.message : 'ATProto sync failed');
	}
};
