import { error } from '@sveltejs/kit';
import { desc, eq, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import type { ObsessionVisibility } from '#lib/obsession';
import { db } from '#lib/server/db';
import { actors, localAccounts, releases, scrobbles } from '#lib/server/db/schema';
import { attachObsessionCovers, getActorObsessions } from '#lib/server/reports';
import { isAcceptedFollower } from '#lib/server/social';

export interface RecentObsessionPick {
	normalizedTrackKey: string;
	track: string;
	artist: string;
	album: string;
	recordingMbid: string | null;
	coverUrl: string | null;
}

function parseVisibility(raw: string | null | undefined): ObsessionVisibility | null {
	if (raw === 'public' || raw === 'unlisted' || raw === 'followers') {
		return raw;
	}
	return null;
}

export async function _loadObsessionsPageData({
	identifier,
	locals
}: {
	identifier: string;
	locals: App.Locals;
}) {
	const lowerId = identifier.trim().toLowerCase();
	const [row] = await db
		.select({
			actorId: actors.id,
			username: localAccounts.username,
			handle: actors.handle,
			displayName: actors.displayName,
			summary: actors.summary,
			avatarUrl: actors.avatarUrl
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(sql`lower(${localAccounts.username}) = ${lowerId}`)
		.limit(1);

	if (!row) {
		error(404, 'Listener not found');
	}

	const isOwner = locals.user?.actor.id === row.actorId;
	const canViewFollowersOnly =
		isOwner || (await isAcceptedFollower(locals.user?.actor.id, row.actorId));

	const raw = getActorObsessions(row.actorId, {
		includeHistory: true,
		includeFollowersOnly: canViewFollowersOnly,
		limit: 50
	});

	const combined = raw.active ? [raw.active, ...raw.history] : raw.history;
	const [enriched, recentTracks] = await Promise.all([
		attachObsessionCovers(row.actorId, combined, {
			includeFollowersOnly: canViewFollowersOnly
		}),
		isOwner
			? db
					.select({
						normalizedTrackKey: scrobbles.normalizedTrackKey,
						track: scrobbles.trackName,
						artist: scrobbles.artistName,
						album: scrobbles.albumName,
						recordingMbid: scrobbles.recordingMbid,
						coverUrl: releases.coverUrl,
						lastListenedAt: sql<number>`max(${scrobbles.listenedAt})`.as('last_listened_at')
					})
					.from(scrobbles)
					.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
					.where(eq(scrobbles.actorId, row.actorId))
					.groupBy(scrobbles.normalizedTrackKey)
					.orderBy(desc(sql`max(${scrobbles.listenedAt})`))
					.limit(10)
					.then((rows): RecentObsessionPick[] =>
						rows.map((item) => ({
							normalizedTrackKey: item.normalizedTrackKey,
							track: item.track,
							artist: item.artist,
							album: item.album,
							recordingMbid: item.recordingMbid,
							coverUrl: item.coverUrl ?? null
						}))
					)
			: Promise.resolve<RecentObsessionPick[]>([])
	]);

	return {
		profile: row,
		isOwner,
		defaultVisibility: isOwner
			? (parseVisibility(locals.user?.account.defaultVisibility) ?? 'public')
			: null,
		recentTracks,
		active: raw.active ? (enriched[0] ?? null) : null,
		history: raw.active ? enriched.slice(1) : enriched
	};
}

export const load: PageServerLoad = async ({ params, locals }) =>
	_loadObsessionsPageData({ identifier: params.identifier, locals });
