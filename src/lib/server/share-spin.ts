import { error } from '@sveltejs/kit';
import { and, eq, gte } from 'drizzle-orm';
import { db } from './db';
import { nowPlaying, releases, scrobbles } from './db/schema';
import { shareSpinToFediverse, type MastodonCrossPostMode } from './federation';

export interface ShareAccountSpinParams {
	actorId: string;
	username: string;
	instanceDomain: string;
	accessToken: string;
	scrobbleId?: string;
	useNowPlaying?: boolean;
	comment?: string;
	postToMastodon?: boolean;
	mastodonMode?: MastodonCrossPostMode;
	fallbackNowPlayingReleaseCover?: boolean;
	missingTargetMessage: string;
}

export async function shareAccountSpin(
	params: ShareAccountSpinParams
): Promise<{ noteUri: string; mastodonUrl: string | null; mastodonWarning: string | null }> {
	let trackName = '';
	let artistName = '';
	let albumName = '';
	let coverUrl: string | null = null;

	if (params.scrobbleId) {
		const [row] = await db
			.select({
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				coverUrl: releases.coverUrl
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(eq(scrobbles.id, params.scrobbleId), eq(scrobbles.actorId, params.actorId)))
			.limit(1);

		if (!row) {
			error(404, 'Scrobble not found');
		}
		trackName = row.trackName;
		artistName = row.artistName;
		albumName = row.albumName;
		coverUrl = row.coverUrl;
	} else if (params.useNowPlaying) {
		if (params.fallbackNowPlayingReleaseCover) {
			const [np] = await db
				.select({
					trackName: nowPlaying.trackName,
					artistName: nowPlaying.artistName,
					albumName: nowPlaying.albumName,
					coverUrl: nowPlaying.coverUrl,
					releaseCoverUrl: releases.coverUrl
				})
				.from(nowPlaying)
				.leftJoin(releases, eq(nowPlaying.releaseId, releases.id))
				.where(and(eq(nowPlaying.actorId, params.actorId), gte(nowPlaying.expiresAt, new Date())))
				.limit(1);

			if (!np) {
				error(404, 'Nothing currently playing');
			}
			trackName = np.trackName;
			artistName = np.artistName;
			albumName = np.albumName;
			coverUrl = np.coverUrl ?? np.releaseCoverUrl ?? null;
		} else {
			const [np] = await db
				.select()
				.from(nowPlaying)
				.where(and(eq(nowPlaying.actorId, params.actorId), gte(nowPlaying.expiresAt, new Date())))
				.limit(1);

			if (!np) {
				error(404, 'Nothing currently playing');
			}
			trackName = np.trackName;
			artistName = np.artistName;
			albumName = np.albumName;
			coverUrl = np.coverUrl;
		}
	} else {
		error(400, params.missingTargetMessage);
	}

	return shareSpinToFediverse({
		actorId: params.actorId,
		username: params.username,
		instanceDomain: params.instanceDomain,
		accessToken: params.accessToken,
		trackName,
		artistName,
		albumName,
		coverUrl,
		comment: params.comment,
		postToMastodon: Boolean(params.postToMastodon),
		mastodonMode: params.mastodonMode
	});
}
