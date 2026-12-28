import { desc, eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { localAccounts, releases, scrobbles } from '#lib/server/db/schema';

export const load: PageServerLoad = async ({ url }) => {
	const origin = (process.env.PUBLIC_ORIGIN?.trim() || url.origin).replace(/\/+$/, '');

	const [latestPublic] = await db
		.select({
			username: localAccounts.username,
			trackName: scrobbles.trackName,
			artistName: scrobbles.artistName,
			albumName: scrobbles.albumName,
			listenedAt: scrobbles.listenedAt,
			coverUrl: releases.coverUrl
		})
		.from(scrobbles)
		.innerJoin(localAccounts, eq(scrobbles.actorId, localAccounts.actorId))
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(eq(scrobbles.visibility, 'public'))
		.orderBy(desc(scrobbles.listenedAt))
		.limit(1);

	return {
		origin,
		samplePlay: latestPublic
			? {
					handle: latestPublic.username,
					listenedAt: latestPublic.listenedAt.toISOString(),
					track: latestPublic.trackName,
					artist: latestPublic.artistName,
					album: latestPublic.albumName,
					coverUrl: latestPublic.coverUrl,
					url: `${origin}/users/${encodeURIComponent(latestPublic.username)}`
				}
			: null
	};
};
