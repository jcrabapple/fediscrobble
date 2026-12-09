import { error } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts, mirrors } from '#lib/server/db/schema';
import type { FeaturedPin } from '#lib/server/federation';
import { getPublicOrigin } from '#lib/server/federation';
import { parseAccountPrefs } from '#lib/server/scheduler';
import { getActorLikes } from '#lib/server/listenbrainz';
import { getProfileStats, type StatsPeriod } from '#lib/server/scrobble';
import { isAcceptedFollower } from '#lib/server/social';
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
			alsoKnownAsJson: actors.alsoKnownAsJson,
			movedToUri: actors.movedToUri,
			prefsJson: localAccounts.prefsJson,
			uri: actors.uri
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(localAccounts.username, identifier))
		.limit(1);

	if (!row) {
		error(404, 'Listener not found');
	}

	const rawPeriod = url.searchParams.get('period');
	const period: StatsPeriod = rawPeriod === '30d' || rawPeriod === 'all' ? rawPeriod : '7d';

	const isOwner = locals.user?.actor.id === row.actorId;
	const canViewFollowersOnly =
		isOwner || (await isAcceptedFollower(locals.user?.actor.id, row.actorId));

	const [stats, milestones, rotation, recentLikes] = await Promise.all([
		getProfileStats(row.actorId, period, {
			includeFollowersOnly: canViewFollowersOnly
		}),
		getActorMilestonesAndStreaks(row.actorId, canViewFollowersOnly),
		getRotationCrate(row.actorId),
		getActorLikes(row.actorId, { limit: 5, offset: 0 })
	]);

	let tasteWithViewer = null;
	if (locals.user && !isOwner) {
		tasteWithViewer = await computeTasteCompatibility(locals.user.actor.id, row.actorId, {
			period: '30d',
			includeFollowersOnlyA: true,
			includeFollowersOnlyB: canViewFollowersOnly
		});
	}

	let atprotoMirror = null;
	if (isOwner) {
		const [mirrorRow] = await db
			.select()
			.from(mirrors)
			.where(and(eq(mirrors.actorId, row.actorId), eq(mirrors.provider, 'atproto')))
			.limit(1);
		if (mirrorRow) {
			atprotoMirror = {
				handle: mirrorRow.handle,
				did: mirrorRow.did,
				pdsUrl: mirrorRow.pdsUrl,
				hasAppPassword: Boolean(mirrorRow.credentialsEnc),
				syncOutbound: mirrorRow.syncOutbound,
				syncInbound: mirrorRow.syncInbound,
				enabled: mirrorRow.enabled,
				lastSyncAt: mirrorRow.lastSyncAt,
				lastError: mirrorRow.lastError
			};
		}
	}

	let alsoKnownAs: string[] = [];
	if (row.alsoKnownAsJson) {
		try {
			const parsedAka = JSON.parse(row.alsoKnownAsJson) as unknown;
			if (Array.isArray(parsedAka)) {
				alsoKnownAs = parsedAka.filter((u): u is string => typeof u === 'string');
			}
		} catch {
			alsoKnownAs = [];
		}
	}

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
			movedToUri: row.movedToUri,
			uri: row.uri
		},
		publicOrigin,
		featured,
		weeklyDigest: prefs?.weeklyDigest ?? null,
		milestones,
		rotation,
		recentLikes,
		tasteWithViewer,
		viewerUsername: locals.user?.account.username ?? null,
		atprotoMirror,
		alsoKnownAs,
		period,
		isOwner,
		stats
	};
}

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadProfilePageData({ identifier: params.identifier, url, locals });
