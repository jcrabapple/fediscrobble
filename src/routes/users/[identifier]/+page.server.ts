import { error } from '@sveltejs/kit';
import { eq, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import type { FeaturedPin } from '#lib/server/federation';
import { getPublicOrigin } from '#lib/server/federation';
import { getActorLikes } from '#lib/server/listenbrainz';
import { getProfileStats, type StatsPeriod } from '#lib/server/scrobble';
import { getViewerFollowStatus } from '#lib/server/social';
import {
	computeTasteCompatibility,
	getActorMilestonesAndStreaks,
	getRotationCrate
} from '#lib/server/taste';

export async function _loadProfilePageData(args: {
	identifier: string;
	url: URL;
	locals: App.Locals;
}) {
	const { identifier, url, locals } = args;
	const lowerIdentifier = identifier.trim().toLowerCase();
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
			movedToUri: actors.movedToUri,
			uri: actors.uri
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(sql`lower(${localAccounts.username}) = ${lowerIdentifier}`)
		.limit(1);

	if (!row) {
		error(404, 'Listener not found');
	}

	const rawPeriod = url.searchParams.get('period');
	const period: StatsPeriod = rawPeriod === '30d' || rawPeriod === 'all' ? rawPeriod : '7d';

	const isOwner = locals.user?.actor.id === row.actorId;
	const viewerFollow =
		locals.user && !isOwner ? await getViewerFollowStatus(locals.user.actor.id, row.actorId) : null;
	const canViewFollowersOnly = isOwner || viewerFollow?.state === 'accepted';

	const [stats, milestones, rotation, recentLikes] = await Promise.all([
		getProfileStats(row.actorId, period, {
			includeFollowersOnly: canViewFollowersOnly
		}),
		getActorMilestonesAndStreaks(row.actorId, canViewFollowersOnly),
		getRotationCrate(row.actorId),
		getActorLikes(row.actorId, {
			limit: 5,
			offset: 0,
			includeFollowersOnly: canViewFollowersOnly
		})
	]);

	let tasteWithViewer = null;
	if (locals.user && !isOwner) {
		tasteWithViewer = await computeTasteCompatibility(locals.user.actor.id, row.actorId, {
			period: '30d',
			includeFollowersOnlyA: true,
			includeFollowersOnlyB: canViewFollowersOnly
		});
	}

	let featured: FeaturedPin | null = null;
	if (row.featuredItemJson) {
		try {
			featured = JSON.parse(row.featuredItemJson) as FeaturedPin;
		} catch {
			featured = null;
		}
	}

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
			movedToUri: row.movedToUri,
			uri: row.uri
		},
		publicOrigin,
		featured,
		milestones,
		rotation,
		recentLikes,
		tasteWithViewer,
		viewerUsername: locals.user?.account.username ?? null,
		viewerFollow,
		period,
		isOwner,
		stats
	};
}

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadProfilePageData({ identifier: params.identifier, url, locals });
