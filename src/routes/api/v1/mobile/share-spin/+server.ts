import { error, json } from '@sveltejs/kit';
import { and, eq, gte } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { decryptSecret } from '#lib/server/crypto';
import { db } from '#lib/server/db';
import { nowPlaying, releases, scrobbles } from '#lib/server/db/schema';
import { shareSpinToFediverse } from '#lib/server/federation';
import { extractAuthToken, findAccountByScrobbleToken } from '#lib/server/scrobble';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };

export const POST: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		error(401, 'Missing authorization token');
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		error(401, 'Invalid authorization token');
	}

	const body = (await request.json().catch(() => null)) as {
		scrobble_id?: string;
		use_now_playing?: boolean;
		comment?: string;
		post_to_mastodon?: boolean;
	} | null;

	let trackName = '';
	let artistName = '';
	let albumName = '';
	let coverUrl: string | null = null;

	if (body?.scrobble_id) {
		const [row] = await db
			.select({
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				coverUrl: releases.coverUrl
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(eq(scrobbles.id, body.scrobble_id), eq(scrobbles.actorId, match.actor.id)))
			.limit(1);

		if (!row) {
			error(404, 'Scrobble not found');
		}
		trackName = row.trackName;
		artistName = row.artistName;
		albumName = row.albumName;
		coverUrl = row.coverUrl;
	} else if (body?.use_now_playing) {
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
			.where(and(eq(nowPlaying.actorId, match.actor.id), gte(nowPlaying.expiresAt, new Date())))
			.limit(1);

		if (!np) {
			error(404, 'Nothing currently playing');
		}
		trackName = np.trackName;
		artistName = np.artistName;
		albumName = np.albumName;
		coverUrl = np.coverUrl ?? np.releaseCoverUrl ?? null;
	} else {
		error(400, 'Provide scrobble_id or use_now_playing');
	}

	const result = await shareSpinToFediverse({
		actorId: match.actor.id,
		username: match.account.username,
		instanceDomain: match.account.instanceDomain,
		accessToken: decryptSecret(match.account.accessToken),
		trackName,
		artistName,
		albumName,
		coverUrl,
		comment: typeof body?.comment === 'string' ? body.comment : undefined,
		postToMastodon: Boolean(body?.post_to_mastodon)
	});

	return json(result, { headers: PRIVATE_NO_STORE });
};
