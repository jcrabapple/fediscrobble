import type { PageServerLoad } from './$types';
import { desc, eq } from 'drizzle-orm';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';

export const load: PageServerLoad = async ({ locals }) => {
	const recentUsers = await db
		.select({
			username: localAccounts.username,
			handle: actors.handle,
			displayName: actors.displayName,
			avatarUrl: actors.avatarUrl
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.orderBy(desc(localAccounts.createdAt))
		.limit(12);

	return {
		user: locals.user
			? {
					username: locals.user.account.username,
					handle: locals.user.actor.handle,
					displayName: locals.user.actor.displayName,
					avatarUrl: locals.user.actor.avatarUrl,
					instanceDomain: locals.user.account.instanceDomain,
					hasScrobbleToken: Boolean(locals.user.account.scrobbleTokenHash)
				}
			: null,
		recentUsers
	};
};
