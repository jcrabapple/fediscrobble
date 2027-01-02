import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import { getFriendsFeed } from '#lib/server/social';

export const GET: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}

	const feed = await getFriendsFeed(auth.actor.id);
	return json(
		{
			listening_room: feed.listeningRoom,
			following: feed.following,
			recent_plays: feed.recentPlays,
			pending_requests: feed.pendingFollowerRequests,
			pending_requests_count: feed.pendingFollowerRequests.length
		},
		{ headers: PRIVATE_NO_STORE }
	);
};
