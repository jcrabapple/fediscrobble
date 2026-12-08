import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getFriendsFeed } from '#lib/server/social';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) {
		redirect(302, '/');
	}

	const feed = await getFriendsFeed(locals.user.actor.id);

	return {
		user: {
			username: locals.user.account.username,
			handle: locals.user.actor.handle,
			displayName: locals.user.actor.displayName
		},
		feed
	};
};
