import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { desc, eq } from 'drizzle-orm';
import {
	consumeAuthErrorFlash,
	isInstanceAdmin,
	prepareMastodonOAuthLogin
} from '#lib/server/auth';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import { getGlobalDiscovery, parseLeaderboardPeriod } from '#lib/server/social';

export const load: PageServerLoad = async ({ locals, url, cookies }) => {
	const authError = consumeAuthErrorFlash(cookies);
	const period = parseLeaderboardPeriod(url.searchParams.get('period'));
	const [recentUsers, discovery, isAdmin] = await Promise.all([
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
		getGlobalDiscovery(period),
		locals.user
			? isInstanceAdmin(
					locals.user.actor.id,
					locals.user.account.username,
					locals.user.actor.handle
				)
			: Promise.resolve(false)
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
					hasScrobbleToken: Boolean(locals.user.account.scrobbleTokenHash),
					isAdmin
				}
			: null,
		publicOrigin: getPublicOrigin(url.origin),
		recentUsers,
		discovery,
		period,
		authError
	};
};

export const actions: Actions = {
	login: async ({ request, url, cookies }) => {
		const formData = await request.formData();
		const raw = formData.get('handle');
		const rawHandle = typeof raw === 'string' ? raw.trim() : '';

		const result = await prepareMastodonOAuthLogin({
			rawHandle,
			url,
			cookies,
			invalidHandleFallback: 'Invalid Fediverse handle'
		});

		if (!result.ok) {
			return fail(result.status, {
				error: result.error,
				handle: rawHandle
			});
		}

		redirect(302, result.authorizeUrl, { external: true });
	}
};
