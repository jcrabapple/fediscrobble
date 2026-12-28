import { json } from '@sveltejs/kit';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { releases, scrobbles, trackFeedback } from '#lib/server/db/schema';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';

const MAX_LIMIT = 100;

export const GET: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}

	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '50', 10);
	const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(MAX_LIMIT, rawLimit)) : 50;
	const rawOffset = Number.parseInt(url.searchParams.get('offset') || '0', 10);
	const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;

	const where = eq(scrobbles.actorId, auth.actor.id);
	const [rows, totalRow] = await Promise.all([
		db
			.select({
				id: scrobbles.id,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				albumArtist: scrobbles.albumArtist,
				durationMs: scrobbles.durationMs,
				visibility: scrobbles.visibility,
				source: scrobbles.source,
				listenedAt: scrobbles.listenedAt,
				normalizedTrackKey: scrobbles.normalizedTrackKey,
				recordingMbid: scrobbles.recordingMbid,
				trackMbId: scrobbles.trackMbId,
				isrc: scrobbles.isrc,
				coverUrl: releases.coverUrl,
				releaseMbid: releases.mbid
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(where)
			.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
			.limit(limit)
			.offset(offset),
		db
			.select({ total: sql<number>`count(*)` })
			.from(scrobbles)
			.where(where)
			.then((r) => Number(r[0]?.total ?? 0))
	]);

	const trackKeys = [...new Set(rows.map((r) => r.normalizedTrackKey))];
	const lovedKeys = new Set<string>();
	if (trackKeys.length > 0) {
		const lovedRows = await db
			.select({ normalizedTrackKey: trackFeedback.normalizedTrackKey })
			.from(trackFeedback)
			.where(
				and(
					eq(trackFeedback.actorId, auth.actor.id),
					eq(trackFeedback.score, 1),
					inArray(trackFeedback.normalizedTrackKey, trackKeys)
				)
			);
		for (const row of lovedRows) lovedKeys.add(row.normalizedTrackKey);
	}

	return json(
		{
			total: totalRow,
			limit,
			offset,
			listens: rows.map((r) => ({
				id: r.id,
				track: r.trackName,
				artist: r.artistName,
				album: r.albumName || null,
				album_artist: r.albumArtist ?? null,
				duration_ms: r.durationMs ?? null,
				visibility: r.visibility,
				source: r.source,
				listened_at: r.listenedAt.toISOString(),
				cover_url: r.coverUrl ?? null,
				loved: lovedKeys.has(r.normalizedTrackKey),
				recording_mbid: r.recordingMbid ?? null,
				track_mbid: r.trackMbId ?? null,
				release_mbid: r.releaseMbid ?? null,
				isrc: r.isrc ?? null
			}))
		},
		{ headers: PRIVATE_NO_STORE }
	);
};
