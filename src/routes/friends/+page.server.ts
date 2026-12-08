import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { isInstanceAdmin } from '#lib/server/auth';
import { getFriendsFeed } from '#lib/server/social';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) {
		redirect(302, '/');
	}

	const [feed, isAdmin] = await Promise.all([
		getFriendsFeed(locals.user.actor.id),
		isInstanceAdmin(locals.user.actor.id, locals.user.account.username, locals.user.actor.handle)
	]);

	return {
		user: {
			username: locals.user.account.username,
			handle: locals.user.actor.handle,
			displayName: locals.user.actor.displayName,
			isAdmin
		},
		feed
	};
};
