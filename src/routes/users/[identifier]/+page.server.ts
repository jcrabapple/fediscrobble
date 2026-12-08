import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import type { FeaturedPin } from '#lib/server/federation';
import { getProfileStats, type StatsPeriod } from '#lib/server/scrobble';
import { isAcceptedFollower } from '#lib/server/social';

export const load: PageServerLoad = async ({ params, url, locals }) => {
	const [row] = await db
		.select({
			actorId: actors.id,
			username: localAccounts.username,
			instanceDomain: localAccounts.instanceDomain,
			mastodonActorUri: localAccounts.mastodonActorUri,
			handle: actors.handle,
			displayName: actors.displayName,
			summary: actors.summary,
			avatarUrl: actors.avatarUrl,
			featuredItemJson: actors.featuredItemJson,
			uri: actors.uri
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(localAccounts.username, params.identifier))
		.limit(1);

	if (!row) {
		error(404, 'Listener not found');
	}

	const rawPeriod = url.searchParams.get('period');
	const period: StatsPeriod = rawPeriod === '30d' || rawPeriod === 'all' ? rawPeriod : '7d';

	const isOwner = locals.user?.actor.id === row.actorId;
	const canViewFollowersOnly =
		isOwner || (await isAcceptedFollower(locals.user?.actor.id, row.actorId));

	const stats = await getProfileStats(row.actorId, period, {
		includeFollowersOnly: canViewFollowersOnly
	});

	let featured: FeaturedPin | null = null;
	if (row.featuredItemJson) {
		try {
			featured = JSON.parse(row.featuredItemJson) as FeaturedPin;
		} catch {
			featured = null;
		}
	}

	return {
		profile: row,
		featured,
		period,
		isOwner,
		stats
	};
};
