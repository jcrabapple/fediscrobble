import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, nowPlaying, releases, scrobbles } from './db/schema';
import { hashScrobbleToken } from './auth';
import { normalizeAlbumKey, normalizeTrackKey, resolveReleaseArtwork } from './metadata';
import { getStreamSubscriberCount, publishPublicListen } from './stream';

export const DEDUP_WINDOW_MS = 120_000;
const DEFAULT_NOW_PLAYING_TTL_MS = 4 * 60 * 1000;
const MIN_NOW_PLAYING_TTL_MS = 60 * 1000;
const MAX_NOW_PLAYING_TTL_MS = 15 * 60 * 1000;

export type ScrobbleVisibility = 'public' | 'unlisted' | 'followers';

export interface ScrobbleInput {
	trackName: string;
	artistName: string;
	albumName?: string;
	durationMs?: number | null;
	releaseMbid?: string | null;
	recordingMbid?: string | null;
	listenedAt?: Date;
	source?: string;
	visibility?: ScrobbleVisibility;
	apActivityUri?: string | null;
	skipFederation?: boolean;
}

export interface ScrobbleResult {
	status: 'recorded' | 'duplicate';
	scrobbleId?: string;
	releaseId?: string | null;
	apActivityUri?: string | null;
}

export interface FederatedScrobblePayload {
	scrobbleId: string;
	actorId: string;
	trackName: string;
	artistName: string;
	albumName: string;
	durationMs: number | null;
	releaseMbid: string | null;
	recordingMbid: string | null;
	visibility: ScrobbleVisibility;
	listenedAt: Date;
}

type ScrobbleFederationHook = (payload: FederatedScrobblePayload) => Promise<string | null>;
let federationHook: ScrobbleFederationHook | null = null;

export function registerScrobbleFederationHook(hook: ScrobbleFederationHook) {
	federationHook = hook;
}

type ScrobbleMirrorHook = (payload: FederatedScrobblePayload & { source: string }) => Promise<void>;
let mirrorHook: ScrobbleMirrorHook | null = null;

export function registerScrobbleMirrorHook(hook: ScrobbleMirrorHook) {
	mirrorHook = hook;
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

	await db
		.insert(releases)
		.values({
			mbid: releaseMbid ?? null,
			artistName,
			albumName,
			normalizedKey
		})
		.onConflictDoNothing({ target: releases.normalizedKey });

	const [existing] = await db
		.select()
		.from(releases)
		.where(eq(releases.normalizedKey, normalizedKey))
		.limit(1);

	if (!existing) {
		throw new Error('Failed to upsert release');
	}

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

export async function updateNowPlaying(
	actorId: string,
	input: Pick<
		ScrobbleInput,
		'trackName' | 'artistName' | 'albumName' | 'durationMs' | 'releaseMbid' | 'visibility'
	>
) {
	const trackName = input.trackName.trim();
	const artistName = input.artistName.trim();
	const albumName = (input.albumName ?? '').trim();
	const visibility: ScrobbleVisibility = input.visibility ?? 'public';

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
			visibility,
			expiresAt
		})
		.onConflictDoUpdate({
			target: nowPlaying.actorId,
			set: {
				trackName,
				artistName,
				albumName,
				coverUrl,
				visibility,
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
	const visibility: ScrobbleVisibility = input.visibility ?? 'public';
	const normalizedTrackKey = normalizeTrackKey(artistName, trackName);

	if (input.apActivityUri) {
		const [existingByUri] = await db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(eq(scrobbles.apActivityUri, input.apActivityUri))
			.limit(1);
		if (existingByUri) {
			return {
				status: 'duplicate',
				scrobbleId: existingByUri.id,
				apActivityUri: input.apActivityUri
			};
		}
	}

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
	let releaseCoverUrl: string | null = null;
	if (albumName) {
		const release = await upsertRelease(artistName, albumName, input.releaseMbid);
		releaseId = release.id;
		releaseCoverUrl = release.coverUrl;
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
			visibility,
			source: input.source ?? 'listenbrainz',
			listenedAt,
			apActivityUri: input.apActivityUri ?? null
		})
		.returning({ id: scrobbles.id });

	let apActivityUri = input.apActivityUri ?? null;

	if (
		!input.skipFederation &&
		federationHook &&
		process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1'
	) {
		try {
			apActivityUri = await federationHook({
				scrobbleId: inserted.id,
				actorId,
				trackName,
				artistName,
				albumName,
				durationMs: input.durationMs ?? null,
				releaseMbid: input.releaseMbid ?? null,
				recordingMbid: input.recordingMbid ?? null,
				visibility,
				listenedAt
			});
			if (apActivityUri) {
				await db.update(scrobbles).set({ apActivityUri }).where(eq(scrobbles.id, inserted.id));
			}
		} catch {
			// Best-effort federation enqueue; never fail local scrobble storage
		}
	}

	if (
		!input.skipFederation &&
		mirrorHook &&
		visibility === 'public' &&
		input.source !== 'atproto' &&
		process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1'
	) {
		try {
			await mirrorHook({
				scrobbleId: inserted.id,
				actorId,
				trackName,
				artistName,
				albumName,
				durationMs: input.durationMs ?? null,
				releaseMbid: input.releaseMbid ?? null,
				recordingMbid: input.recordingMbid ?? null,
				visibility,
				listenedAt,
				source: input.source ?? 'listenbrainz'
			});
		} catch {
			// Best-effort outbound ATProto mirror
		}
	}

	if (visibility === 'public' && getStreamSubscriberCount() > 0) {
		const [actorRow] = await db
			.select({
				handle: actors.handle,
				displayName: actors.displayName,
				uri: actors.uri
			})
			.from(actors)
			.where(eq(actors.id, actorId))
			.limit(1);

		if (actorRow) {
			publishPublicListen({
				id: inserted.id,
				track: trackName,
				artist: artistName,
				album: albumName,
				cover_url: releaseCoverUrl,
				listened_at: listenedAt.toISOString(),
				source: input.source ?? 'listenbrainz',
				actor: {
					handle: actorRow.handle,
					display_name: actorRow.displayName || actorRow.handle,
					uri: actorRow.uri
				}
			});
		}
	}

	return {
		status: 'recorded',
		scrobbleId: inserted.id,
		releaseId,
		apActivityUri
	};
}

export type StatsPeriod = '7d' | '30d' | 'all';

export async function getProfileStats(
	actorId: string,
	period: StatsPeriod = '7d',
	options?: { includeFollowersOnly?: boolean }
) {
	const now = new Date();
	const allowedVisibilities: ScrobbleVisibility[] = options?.includeFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const visibilityClause = and(
		eq(scrobbles.actorId, actorId),
		inArray(scrobbles.visibility, allowedVisibilities)
	);

	const since =
		period === '7d'
			? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
			: period === '30d'
				? new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
				: null;

	const periodFilter = since
		? and(visibilityClause, gte(scrobbles.listenedAt, since))
		: visibilityClause;

	const [current] = await db
		.select()
		.from(nowPlaying)
		.where(
			and(
				eq(nowPlaying.actorId, actorId),
				gte(nowPlaying.expiresAt, now),
				inArray(nowPlaying.visibility, allowedVisibilities)
			)
		)
		.limit(1);

	const recent = await db
		.select({
			id: scrobbles.id,
			trackName: scrobbles.trackName,
			artistName: scrobbles.artistName,
			albumName: scrobbles.albumName,
			visibility: scrobbles.visibility,
			source: scrobbles.source,
			listenedAt: scrobbles.listenedAt,
			releaseId: scrobbles.releaseId,
			coverUrl: sql<string | null>`coalesce(${releases.customCoverUrl}, ${releases.coverUrl})`
		})
		.from(scrobbles)
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(visibilityClause)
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
		.where(visibilityClause);

	return {
		nowPlaying: current ?? null,
		recentScrobbles: recent,
		topArtists,
		topAlbums,
		totalScrobbles: Number(countRow?.total ?? 0)
	};
}
