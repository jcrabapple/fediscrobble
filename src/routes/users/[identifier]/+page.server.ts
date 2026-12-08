import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import type { FeaturedPin } from '#lib/server/federation';
import { getPublicOrigin } from '#lib/server/federation';
import { parseAccountPrefs } from '#lib/server/scheduler';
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
			prefsJson: localAccounts.prefsJson,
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

	const prefs = isOwner ? parseAccountPrefs(row.prefsJson) : null;
	const publicOrigin = getPublicOrigin(url.origin);

	return {
		profile: {
			actorId: row.actorId,
			username: row.username,
			instanceDomain: row.instanceDomain,
			mastodonActorUri: row.mastodonActorUri,
			handle: row.handle,
			displayName: row.displayName,
			summary: row.summary,
			avatarUrl: row.avatarUrl,
			uri: row.uri
		},
		publicOrigin,
		featured,
		weeklyDigest: prefs?.weeklyDigest ?? null,
		period,
		isOwner,
		stats
	};
};
