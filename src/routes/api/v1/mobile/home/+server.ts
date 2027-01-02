import { json } from '@sveltejs/kit';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { nowPlaying, releases, scrobbles, trackFeedback } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import { normalizeTrackKey } from '#lib/server/metadata';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import { resolvePublicProfileWebUrl } from '#lib/server/public-api';
import { getActiveObsessionForViewer } from '#lib/server/reports';

export const GET: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	const match = auth;

	const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '30', 10);
	const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, rawLimit)) : 30;
	const now = new Date();

	const [countRow, currentNp, recentRows] = await Promise.all([
		db
			.select({ total: sql<number>`count(*)` })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, match.actor.id))
			.then((rows) => rows[0]),
		db
			.select({
				trackName: nowPlaying.trackName,
				artistName: nowPlaying.artistName,
				albumName: nowPlaying.albumName,
				coverUrl: nowPlaying.coverUrl,
				expiresAt: nowPlaying.expiresAt,
				visibility: nowPlaying.visibility,
				releaseCoverUrl: releases.coverUrl
			})
			.from(nowPlaying)
			.leftJoin(releases, eq(nowPlaying.releaseId, releases.id))
			.where(and(eq(nowPlaying.actorId, match.actor.id), gte(nowPlaying.expiresAt, now)))
			.limit(1)
			.then((rows) => rows[0] ?? null),
		db
			.select({
				id: scrobbles.id,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				albumArtist: scrobbles.albumArtist,
				mediaPlayer: scrobbles.mediaPlayer,
				normalizedTrackKey: scrobbles.normalizedTrackKey,
				durationMs: scrobbles.durationMs,
				visibility: scrobbles.visibility,
				source: scrobbles.source,
				listenedAt: scrobbles.listenedAt,
				coverUrl: releases.coverUrl
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(eq(scrobbles.actorId, match.actor.id))
			.orderBy(desc(scrobbles.listenedAt))
			.limit(limit)
	]);

	const keysSet = new Set(recentRows.map((r) => r.normalizedTrackKey));
	const npKey = currentNp ? normalizeTrackKey(currentNp.artistName, currentNp.trackName) : null;
	if (npKey) keysSet.add(npKey);

	const keys = [...keysSet];
	const lovedKeys = new Set<string>();
	if (keys.length > 0) {
		const feedbackRows = await db
			.select({ normalizedTrackKey: trackFeedback.normalizedTrackKey })
			.from(trackFeedback)
			.where(
				and(
					eq(trackFeedback.actorId, match.actor.id),
					eq(trackFeedback.score, 1),
					inArray(trackFeedback.normalizedTrackKey, keys)
				)
			);
		for (const fb of feedbackRows) {
			lovedKeys.add(fb.normalizedTrackKey);
		}
	}

	const origin = getPublicOrigin(url.origin);
	const activeObsession = getActiveObsessionForViewer(match.actor.id, true);

	return json(
		{
			account: {
				username: match.account.username,
				handle: match.actor.handle,
				display_name: match.actor.displayName || match.account.username,
				avatar_url: match.actor.avatarUrl,
				profile_url: resolvePublicProfileWebUrl(match.actor, match.account.username, origin),
				instance_domain: match.account.instanceDomain,
				default_visibility: match.account.defaultVisibility,
				require_follow_approval: match.account.requireFollowApproval,
				total_scrobbles: Number(countRow?.total ?? 0)
			},
			now_playing: currentNp
				? {
						track: currentNp.trackName,
						artist: currentNp.artistName,
						album: currentNp.albumName || null,
						cover_url: currentNp.coverUrl ?? currentNp.releaseCoverUrl ?? null,
						visibility: currentNp.visibility,
						expires_at: currentNp.expiresAt.toISOString(),
						loved: npKey ? lovedKeys.has(npKey) : false
					}
				: null,
			active_obsession: activeObsession,
			recent_spins: recentRows.map((row) => ({
				id: row.id,
				track: row.trackName,
				artist: row.artistName,
				album: row.albumName || null,
				album_artist: row.albumArtist ?? null,
				media_player: row.mediaPlayer ?? null,
				cover_url: row.coverUrl ?? null,
				duration_ms: row.durationMs ?? null,
				visibility: row.visibility,
				listened_at: row.listenedAt.toISOString(),
				loved: lovedKeys.has(row.normalizedTrackKey),
				source: row.source
			}))
		},
		{ headers: PRIVATE_NO_STORE }
	);
};
