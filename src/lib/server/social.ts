import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import {
	actors,
	apFollows,
	localAccounts,
	nowPlaying,
	relaySubscriptions,
	releases,
	scrobbles
} from './db/schema';
import { queueMissingArtworkLookups } from './metadata';

import {
	LEADERBOARD_PERIODS,
	parseLeaderboardPeriod,
	type LeaderboardPeriod
} from '#lib/stats-period';

export type { LeaderboardPeriod };
export { LEADERBOARD_PERIODS, parseLeaderboardPeriod };

export function getLeaderboardPeriodSince(
	period: LeaderboardPeriod,
	now: Date = new Date()
): Date | null {
	switch (period) {
		case 'today':
			return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
		case 'week':
			return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
		case 'month':
			return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
		case 'all_time':
			return null;
	}
}

export type ViewerFollowState = 'accepted' | 'pending' | null;

export interface ViewerFollowStatus {
	followId: string | null;
	state: ViewerFollowState;
}

export async function getViewerFollowStatus(
	viewerActorId: string | null | undefined,
	targetActorId: string
): Promise<ViewerFollowStatus> {
	if (!viewerActorId || viewerActorId === targetActorId) {
		return { followId: null, state: null };
	}

	const [row] = await db
		.select({ id: apFollows.id, state: apFollows.state })
		.from(apFollows)
		.where(
			and(eq(apFollows.followerActorId, viewerActorId), eq(apFollows.targetActorId, targetActorId))
		)
		.limit(1);

	if (!row || (row.state !== 'accepted' && row.state !== 'pending')) {
		return { followId: null, state: null };
	}

	return { followId: row.id, state: row.state };
}

export async function isAcceptedFollower(
	viewerActorId: string | null | undefined,
	targetActorId: string
): Promise<boolean> {
	if (!viewerActorId) return false;
	if (viewerActorId === targetActorId) return true;

	const status = await getViewerFollowStatus(viewerActorId, targetActorId);
	return status.state === 'accepted';
}

export async function getGlobalDiscovery(rawPeriod: LeaderboardPeriod = 'week') {
	const period = parseLeaderboardPeriod(rawPeriod);
	const now = new Date();
	const since = getLeaderboardPeriodSince(period, now);

	const justPlayedRows = await db
		.select({
			id: scrobbles.id,
			trackName: scrobbles.trackName,
			artistName: scrobbles.artistName,
			albumName: scrobbles.albumName,
			listenedAt: scrobbles.listenedAt,
			atprotoUri: scrobbles.atprotoUri,
			actorHandle: actors.handle,
			actorDisplayName: actors.displayName,
			actorAvatarUrl: actors.avatarUrl,
			actorUri: actors.uri,
			isLocal: actors.isLocal,
			actorUsername: localAccounts.username,
			releaseId: scrobbles.releaseId,
			coverUrl: releases.coverUrl
		})
		.from(scrobbles)
		.innerJoin(actors, eq(scrobbles.actorId, actors.id))
		.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(eq(scrobbles.visibility, 'public'))
		.orderBy(desc(scrobbles.listenedAt))
		.limit(20);

	const justPlayed = justPlayedRows.map((row) => ({
		id: row.id,
		trackName: row.trackName,
		artistName: row.artistName,
		albumName: row.albumName,
		listenedAt: row.listenedAt,
		atprotoUri: row.atprotoUri,
		actorHandle: row.actorHandle,
		actorDisplayName: row.actorDisplayName,
		actorAvatarUrl: row.actorAvatarUrl,
		actorUri: row.actorUri,
		isLocal: row.isLocal,
		actorUsername: row.actorUsername ?? null,
		coverUrl: row.coverUrl
	}));

	const periodClause = since
		? and(eq(scrobbles.visibility, 'public'), gte(scrobbles.listenedAt, since))
		: eq(scrobbles.visibility, 'public');

	const [summaryRow] = await db
		.select({
			totalListens: sql<number>`count(*)`,
			totalListeners: sql<number>`count(distinct ${scrobbles.actorId})`
		})
		.from(scrobbles)
		.where(periodClause);

	const topListeners = await db
		.select({
			actorId: actors.id,
			handle: actors.handle,
			username: localAccounts.username,
			displayName: actors.displayName,
			avatarUrl: actors.avatarUrl,
			uri: actors.uri,
			isLocal: actors.isLocal,
			playCount: sql<number>`count(*)`.as('play_count')
		})
		.from(scrobbles)
		.innerJoin(actors, eq(scrobbles.actorId, actors.id))
		.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
		.where(periodClause)
		.groupBy(actors.id)
		.orderBy(desc(sql`count(*)`))
		.limit(10);

	const topArtists = await db
		.select({
			artistName: scrobbles.artistName,
			playCount: sql<number>`count(*)`.as('play_count')
		})
		.from(scrobbles)
		.where(periodClause)
		.groupBy(scrobbles.normalizedArtistKey)
		.orderBy(desc(sql`count(*)`))
		.limit(10);

	const topTracks = await db
		.select({
			trackName: scrobbles.trackName,
			artistName: scrobbles.artistName,
			playCount: sql<number>`count(*)`.as('play_count')
		})
		.from(scrobbles)
		.where(periodClause)
		.groupBy(scrobbles.normalizedTrackKey)
		.orderBy(desc(sql`count(*)`))
		.limit(10);

	const topAlbums = await db
		.select({
			releaseId: releases.id,
			albumName: releases.albumName,
			artistName: releases.artistName,
			coverUrl: releases.coverUrl,
			playCount: sql<number>`count(*)`.as('play_count')
		})
		.from(scrobbles)
		.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(and(periodClause, sql`trim(${releases.albumName}) != ''`))
		.groupBy(releases.id)
		.orderBy(desc(sql`count(*)`))
		.limit(6);

	const missingReleaseIds: string[] = [];
	for (const album of topAlbums) {
		if (!album.coverUrl) missingReleaseIds.push(album.releaseId);
	}
	for (const play of justPlayedRows) {
		if (play.releaseId && !play.coverUrl) missingReleaseIds.push(play.releaseId);
	}
	if (missingReleaseIds.length > 0) {
		queueMissingArtworkLookups(missingReleaseIds, 5);
	}

	return {
		period,
		justPlayed,
		weeklySummary: {
			totalListens: Number(summaryRow?.totalListens ?? 0),
			totalListeners: Number(summaryRow?.totalListeners ?? 0)
		},
		topListeners,
		topArtists,
		topTracks,
		topAlbums
	};
}

export async function getFriendsFeed(viewerActorId: string) {
	const now = new Date();

	const following = await db
		.select({
			followId: apFollows.id,
			state: apFollows.state,
			actorId: actors.id,
			handle: actors.handle,
			displayName: actors.displayName,
			avatarUrl: actors.avatarUrl,
			uri: actors.uri,
			isLocal: actors.isLocal
		})
		.from(apFollows)
		.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
		.where(eq(apFollows.followerActorId, viewerActorId))
		.orderBy(desc(apFollows.createdAt));

	const acceptedTargetIds = following.filter((f) => f.state === 'accepted').map((f) => f.actorId);

	const roomActorIds = [viewerActorId, ...acceptedTargetIds];

	const listeningRoomRows = await db
		.select({
			actorId: actors.id,
			handle: actors.handle,
			displayName: actors.displayName,
			avatarUrl: actors.avatarUrl,
			uri: actors.uri,
			isLocal: actors.isLocal,
			trackName: nowPlaying.trackName,
			artistName: nowPlaying.artistName,
			albumName: nowPlaying.albumName,
			coverUrl: nowPlaying.coverUrl,
			releaseCoverUrl: releases.coverUrl,
			expiresAt: nowPlaying.expiresAt
		})
		.from(nowPlaying)
		.innerJoin(actors, eq(nowPlaying.actorId, actors.id))
		.leftJoin(releases, eq(nowPlaying.releaseId, releases.id))
		.where(and(inArray(nowPlaying.actorId, roomActorIds), gte(nowPlaying.expiresAt, now)));

	const listeningRoom = listeningRoomRows.map(({ releaseCoverUrl, coverUrl, ...rest }) => ({
		...rest,
		coverUrl: coverUrl ?? releaseCoverUrl ?? null
	}));

	const recentPlays =
		acceptedTargetIds.length === 0
			? []
			: await db
					.select({
						id: scrobbles.id,
						trackName: scrobbles.trackName,
						artistName: scrobbles.artistName,
						albumName: scrobbles.albumName,
						visibility: scrobbles.visibility,
						listenedAt: scrobbles.listenedAt,
						atprotoUri: scrobbles.atprotoUri,
						actorHandle: actors.handle,
						actorDisplayName: actors.displayName,
						actorAvatarUrl: actors.avatarUrl,
						actorUri: actors.uri,
						actorUsername: localAccounts.username,
						isLocal: actors.isLocal,
						coverUrl: releases.coverUrl
					})
					.from(scrobbles)
					.innerJoin(actors, eq(scrobbles.actorId, actors.id))
					.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
					.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
					.where(inArray(scrobbles.actorId, acceptedTargetIds))
					.orderBy(desc(scrobbles.listenedAt))
					.limit(40);

	const followers = await db
		.select({
			followId: apFollows.id,
			state: apFollows.state,
			actorId: actors.id,
			handle: actors.handle,
			displayName: actors.displayName,
			avatarUrl: actors.avatarUrl,
			uri: actors.uri,
			isLocal: actors.isLocal
		})
		.from(apFollows)
		.innerJoin(actors, eq(apFollows.followerActorId, actors.id))
		.where(eq(apFollows.targetActorId, viewerActorId))
		.orderBy(desc(apFollows.createdAt));

	const pendingFollowerRequests = followers.filter((f) => f.state === 'pending');
	const acceptedFollowers = followers.filter((f) => f.state === 'accepted');

	const relays = await db
		.select()
		.from(relaySubscriptions)
		.orderBy(desc(relaySubscriptions.createdAt));

	return {
		following,
		followers: acceptedFollowers,
		pendingFollowerRequests,
		listeningRoom,
		recentPlays,
		relays
	};
}
