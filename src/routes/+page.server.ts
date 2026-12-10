import type { PageServerLoad } from './$types';
import { desc, eq } from 'drizzle-orm';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import { getGlobalDiscovery } from '#lib/server/social';

export const load: PageServerLoad = async ({ locals, url }) => {
	const [recentUsers, discovery] = await Promise.all([
		db
			.select({
				username: localAccounts.username,
				handle: actors.handle,
				displayName: actors.displayName,
				avatarUrl: actors.avatarUrl
			})
			.from(localAccounts)
			.innerJoin(actors, eq(localAccounts.actorId, actors.id))
			.orderBy(desc(localAccounts.createdAt))
			.limit(12),
		getGlobalDiscovery()
	]);

	return {
		user: locals.user
			? {
					username: locals.user.account.username,
					handle: locals.user.actor.handle,
					displayName: locals.user.actor.displayName,
					avatarUrl: locals.user.actor.avatarUrl,
					instanceDomain: locals.user.account.instanceDomain,
					defaultVisibility: locals.user.account.defaultVisibility,
					requireFollowApproval: locals.user.account.requireFollowApproval,
					hasScrobbleToken: Boolean(locals.user.account.scrobbleTokenHash)
				}
			: null,
		publicOrigin: getPublicOrigin(url.origin),
		recentUsers,
		discovery
	};
};
