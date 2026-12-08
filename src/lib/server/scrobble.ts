import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, nowPlaying, releases, scrobbles } from './db/schema';
import { hashScrobbleToken } from './auth';
import { normalizeAlbumKey, normalizeTrackKey, resolveReleaseArtwork } from './metadata';

export const DEDUP_WINDOW_MS = 120_000;
const DEFAULT_NOW_PLAYING_TTL_MS = 4 * 60 * 1000;
const MIN_NOW_PLAYING_TTL_MS = 60 * 1000;
const MAX_NOW_PLAYING_TTL_MS = 15 * 60 * 1000;

export interface ScrobbleInput {
	trackName: string;
	artistName: string;
	albumName?: string;
	durationMs?: number | null;
	releaseMbid?: string | null;
	listenedAt?: Date;
	source?: string;
	visibility?: 'public' | 'unlisted' | 'followers';
}

export interface ScrobbleResult {
	status: 'recorded' | 'duplicate';
	scrobbleId?: string;
	releaseId?: string | null;
}

export function extractAuthToken(request: Request, url?: URL): string | null {
	const authHeader = request.headers.get('authorization');
	if (authHeader) {
		const match = authHeader.match(/^(?:Token|Bearer)\s+(.+)$/i);
		if (match?.[1]) {
			return match[1].trim();
		}
	}
	const queryToken = url?.searchParams.get('token');
	return queryToken ? queryToken.trim() : null;
}

export async function findAccountByScrobbleToken(token: string) {
	if (!token) return null;
	const tokenHash = hashScrobbleToken(token);
	const [row] = await db
		.select({
			actor: actors,
			account: localAccounts
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(localAccounts.scrobbleTokenHash, tokenHash))
		.limit(1);

	return row ?? null;
}

async function upsertRelease(
	artistName: string,
	albumName: string,
	releaseMbid?: string | null
): Promise<{ id: string; coverUrl: string | null }> {
	const normalizedKey = normalizeAlbumKey(artistName, albumName);
	const [existing] = await db
		.select()
		.from(releases)
		.where(eq(releases.normalizedKey, normalizedKey))
		.limit(1);

	if (existing) {
		if (releaseMbid && !existing.mbid) {
			await db.update(releases).set({ mbid: releaseMbid }).where(eq(releases.id, existing.id));
		}
		if (!existing.customCoverUrl && !existing.coverUrl && !existing.artworkCheckedAt) {
			void resolveReleaseArtwork(existing.id);
		}
		return {
			id: existing.id,
			coverUrl: existing.customCoverUrl ?? existing.coverUrl ?? null
		};
	}

	const [inserted] = await db
		.insert(releases)
		.values({
			mbid: releaseMbid ?? null,
			artistName,
			albumName,
			normalizedKey
		})
		.returning({ id: releases.id });

	void resolveReleaseArtwork(inserted.id);
	return { id: inserted.id, coverUrl: null };
}

export async function updateNowPlaying(
	actorId: string,
	input: Pick<
		ScrobbleInput,
		'trackName' | 'artistName' | 'albumName' | 'durationMs' | 'releaseMbid'
	>
) {
	const trackName = input.trackName.trim();
	const artistName = input.artistName.trim();
	const albumName = (input.albumName ?? '').trim();

	let coverUrl: string | null = null;
	if (albumName) {
		const release = await upsertRelease(artistName, albumName, input.releaseMbid);
		coverUrl = release.coverUrl;
	}

	const rawTtl =
		input.durationMs && input.durationMs > 0 ? input.durationMs : DEFAULT_NOW_PLAYING_TTL_MS;
	const ttlMs = Math.min(MAX_NOW_PLAYING_TTL_MS, Math.max(MIN_NOW_PLAYING_TTL_MS, rawTtl));
	const expiresAt = new Date(Date.now() + ttlMs);

	await db
		.insert(nowPlaying)
		.values({
			actorId,
			trackName,
			artistName,
			albumName,
			coverUrl,
			expiresAt
		})
		.onConflictDoUpdate({
			target: nowPlaying.actorId,
			set: {
				trackName,
				artistName,
				albumName,
				coverUrl,
				expiresAt
			}
		});
}

export async function recordScrobble(
	actorId: string,
	input: ScrobbleInput
): Promise<ScrobbleResult> {
	const trackName = input.trackName.trim();
	const artistName = input.artistName.trim();
	const albumName = (input.albumName ?? '').trim();
	const listenedAt = input.listenedAt ?? new Date();
	const normalizedTrackKey = normalizeTrackKey(artistName, trackName);

	const windowStart = new Date(listenedAt.getTime() - DEDUP_WINDOW_MS);
	const windowEnd = new Date(listenedAt.getTime() + DEDUP_WINDOW_MS);

	const [duplicate] = await db
		.select({ id: scrobbles.id })
		.from(scrobbles)
		.where(
			and(
				eq(scrobbles.actorId, actorId),
				eq(scrobbles.normalizedTrackKey, normalizedTrackKey),
				gte(scrobbles.listenedAt, windowStart),
				lte(scrobbles.listenedAt, windowEnd)
			)
		)
		.limit(1);

	if (duplicate) {
		return { status: 'duplicate', scrobbleId: duplicate.id };
	}

	let releaseId: string | null = null;
	if (albumName) {
		const release = await upsertRelease(artistName, albumName, input.releaseMbid);
		releaseId = release.id;
	}

	const [inserted] = await db
		.insert(scrobbles)
		.values({
			actorId,
			releaseId,
			trackName,
			artistName,
			albumName,
			normalizedTrackKey,
			durationMs: input.durationMs ?? null,
			visibility: input.visibility ?? 'public',
			source: input.source ?? 'listenbrainz',
			listenedAt
		})
		.returning({ id: scrobbles.id });

	return {
		status: 'recorded',
		scrobbleId: inserted.id,
		releaseId
	};
}

export type StatsPeriod = '7d' | '30d' | 'all';

export async function getProfileStats(actorId: string, period: StatsPeriod = '7d') {
	const now = new Date();
	const since =
		period === '7d'
			? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
			: period === '30d'
				? new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
				: null;

	const periodFilter = since
		? and(eq(scrobbles.actorId, actorId), gte(scrobbles.listenedAt, since))
		: eq(scrobbles.actorId, actorId);

	const [current] = await db
		.select()
		.from(nowPlaying)
		.where(and(eq(nowPlaying.actorId, actorId), gte(nowPlaying.expiresAt, now)))
		.limit(1);

	const recent = await db
		.select({
			id: scrobbles.id,
			trackName: scrobbles.trackName,
			artistName: scrobbles.artistName,
			albumName: scrobbles.albumName,
			source: scrobbles.source,
			listenedAt: scrobbles.listenedAt,
			releaseId: scrobbles.releaseId,
			coverUrl: sql<string | null>`coalesce(${releases.customCoverUrl}, ${releases.coverUrl})`
		})
		.from(scrobbles)
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(eq(scrobbles.actorId, actorId))
		.orderBy(desc(scrobbles.listenedAt))
		.limit(25);

	const topArtists = await db
		.select({
			artistName: scrobbles.artistName,
			playCount: sql<number>`count(*)`.as('play_count')
		})
		.from(scrobbles)
		.where(periodFilter)
		.groupBy(scrobbles.artistName)
		.orderBy(desc(sql`count(*)`))
		.limit(10);

	const topAlbums = await db
		.select({
			releaseId: releases.id,
			artistName: releases.artistName,
			albumName: releases.albumName,
			coverUrl: sql<string | null>`coalesce(${releases.customCoverUrl}, ${releases.coverUrl})`,
			customCoverUrl: releases.customCoverUrl,
			playCount: sql<number>`count(*)`.as('play_count')
		})
		.from(scrobbles)
		.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(periodFilter)
		.groupBy(releases.id)
		.orderBy(desc(sql`count(*)`))
		.limit(9);

	const [countRow] = await db
		.select({ total: sql<number>`count(*)` })
		.from(scrobbles)
		.where(eq(scrobbles.actorId, actorId));

	return {
		nowPlaying: current ?? null,
		recentScrobbles: recent,
		topArtists,
		topAlbums,
		totalScrobbles: Number(countRow?.total ?? 0)
	};
}
