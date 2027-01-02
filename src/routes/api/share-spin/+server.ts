import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { shareAccountSpin } from '#lib/server/share-spin';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		scrobbleId?: string;
		useNowPlaying?: boolean;
		comment?: string;
		postToMastodon?: boolean;
		mastodonMode?: string;
	} | null;

	const mastodonMode =
		body?.mastodonMode === 'boost' || body?.mastodonMode === 'native'
			? body.mastodonMode
			: undefined;

	const result = await shareAccountSpin({
		actorId: locals.user.actor.id,
		username: locals.user.account.username,
		instanceDomain: locals.user.account.instanceDomain,
		accessToken: locals.user.account.accessToken,
		scrobbleId: body?.scrobbleId,
		useNowPlaying: body?.useNowPlaying,
		comment: body?.comment,
		postToMastodon: Boolean(body?.postToMastodon),
		mastodonMode,
		fallbackNowPlayingReleaseCover: false,
		missingTargetMessage: 'Provide scrobbleId or useNowPlaying'
	});

	return json(result);
};
