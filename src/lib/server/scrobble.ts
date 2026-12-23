import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from './db';
import { actors, apiTokens, localAccounts, nowPlaying, releases, scrobbles } from './db/schema';
import { hashScrobbleToken } from './auth';
import {
	normalizeAlbumKey,
	normalizeKeyPart,
	normalizeTrackKey,
	resolveReleaseArtwork
} from './metadata';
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
	atprotoUri?: string | null;
	skipFederation?: boolean;
	skipStream?: boolean;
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

	if (row) return row;

	const [deviceRow] = await db
		.select({
			tokenId: apiTokens.id,
			actor: actors,
			account: localAccounts
		})
		.from(apiTokens)
		.innerJoin(localAccounts, eq(apiTokens.actorId, localAccounts.actorId))
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(apiTokens.tokenHash, tokenHash))
		.limit(1);

	if (!deviceRow) return null;

	void db
		.update(apiTokens)
		.set({ lastUsedAt: new Date() })
		.where(eq(apiTokens.id, deviceRow.tokenId))
		.catch(() => {});

	return {
		actor: deviceRow.actor,
		account: deviceRow.account
	};
}

function upsertReleaseSync(
	tx: Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db,
	artistName: string,
	albumName: string,
	releaseMbid?: string | null
): { id: string; coverUrl: string | null; shouldResolveArtwork: boolean; forceArtwork: boolean } {
	const cleanMbid = releaseMbid?.trim() || null;
	const normalizedKey = normalizeAlbumKey(artistName, albumName);

	tx.insert(releases)
		.values({
			mbid: cleanMbid,
			artistName,
			albumName,
			normalizedKey
		})
		.onConflictDoNothing({ target: releases.normalizedKey })
		.run();

	const existing = tx
		.select()
		.from(releases)
		.where(eq(releases.normalizedKey, normalizedKey))
		.limit(1)
		.get();

	if (!existing) {
		throw new Error('Failed to upsert release');
	}

	let populatedMbid = false;
	if (cleanMbid && !existing.mbid) {
		tx.update(releases).set({ mbid: cleanMbid }).where(eq(releases.id, existing.id)).run();
		populatedMbid = true;
	}

	const shouldResolveArtwork = !existing.coverUrl && (!existing.artworkCheckedAt || populatedMbid);

	return {
		id: existing.id,
		coverUrl: existing.coverUrl ?? null,
		shouldResolveArtwork,
		forceArtwork: populatedMbid
	};
}

export async function updateNowPlaying(
	actorId: string,
	input: Pick<
		ScrobbleInput,
		'trackName' | 'artistName' | 'albumName' | 'durationMs' | 'releaseMbid' | 'visibility'
	>
) {
	const trackName = input.trackName.trim().slice(0, 300);
	const artistName = input.artistName.trim().slice(0, 300);
	const albumName = (input.albumName ?? '').trim().slice(0, 300);
	const visibility: ScrobbleVisibility = input.visibility ?? 'public';

	let releaseId: string | null = null;
	let coverUrl: string | null = null;
	if (albumName) {
		const release = upsertReleaseSync(db, artistName, albumName, input.releaseMbid);
		releaseId = release.id;
		coverUrl = release.coverUrl;
		if (release.shouldResolveArtwork) {
			void resolveReleaseArtwork(release.id, { force: release.forceArtwork });
		}
	}

	const rawTtl =
		input.durationMs && input.durationMs > 0 ? input.durationMs : DEFAULT_NOW_PLAYING_TTL_MS;
	const ttlMs = Math.min(MAX_NOW_PLAYING_TTL_MS, Math.max(MIN_NOW_PLAYING_TTL_MS, rawTtl));
	const expiresAt = new Date(Date.now() + ttlMs);

	await db
		.insert(nowPlaying)
		.values({
			actorId,
			releaseId,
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
				releaseId,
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
	const trackName = input.trackName.trim().slice(0, 300);
	const artistName = input.artistName.trim().slice(0, 300);
	const albumName = (input.albumName ?? '').trim().slice(0, 300);
	const nowMs = Date.now();
	let listenedAt = input.listenedAt ?? new Date(nowMs);
	if (listenedAt.getTime() > nowMs + 10 * 60 * 1000) {
		listenedAt = new Date(nowMs);
	}
	const visibility: ScrobbleVisibility = input.visibility ?? 'public';
	const normalizedArtistKey = normalizeKeyPart(artistName);
	const normalizedTrackKey = normalizeTrackKey(artistName, trackName);
	const cleanReleaseMbid = input.releaseMbid?.trim() || null;
	const cleanRecordingMbid = input.recordingMbid?.trim() || null;

	// Scale dedup window down for tracks shorter than 2 minutes so legitimate back-to-back repeats are preserved
	const dedupWindowMs =
		typeof input.durationMs === 'number' &&
		Number.isFinite(input.durationMs) &&
		input.durationMs > 0 &&
		input.durationMs < DEDUP_WINDOW_MS
			? Math.max(20_000, Math.floor(input.durationMs * 0.8))
			: DEDUP_WINDOW_MS;

	const windowStart = new Date(listenedAt.getTime() - dedupWindowMs);
	const windowEnd = new Date(listenedAt.getTime() + dedupWindowMs);

	let pendingArtworkLookup: { id: string; force: boolean } | null = null;

	const txResult = db.transaction(
		(tx) => {
			if (input.apActivityUri) {
				const existingByUri = tx
					.select({ id: scrobbles.id })
					.from(scrobbles)
					.where(eq(scrobbles.apActivityUri, input.apActivityUri))
					.limit(1)
					.get();
				if (existingByUri) {
					return {
						status: 'duplicate' as const,
						scrobbleId: existingByUri.id,
						apActivityUri: input.apActivityUri
					};
				}
			}

			if (input.atprotoUri) {
				const existingByAtUri = tx
					.select({ id: scrobbles.id })
					.from(scrobbles)
					.where(eq(scrobbles.atprotoUri, input.atprotoUri))
					.limit(1)
					.get();
				if (existingByAtUri) {
					return {
						status: 'duplicate' as const,
						scrobbleId: existingByAtUri.id,
						apActivityUri: input.apActivityUri ?? null
					};
				}
			}

			const duplicate = tx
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
				.limit(1)
				.get();

			if (duplicate) {
				return { status: 'duplicate' as const, scrobbleId: duplicate.id };
			}

			let releaseId: string | null = null;
			let releaseCoverUrl: string | null = null;
			if (albumName) {
				const release = upsertReleaseSync(tx, artistName, albumName, cleanReleaseMbid);
				releaseId = release.id;
				releaseCoverUrl = release.coverUrl;
				if (release.shouldResolveArtwork) {
					pendingArtworkLookup = { id: release.id, force: release.forceArtwork };
				}
			}

			const inserted = tx
				.insert(scrobbles)
				.values({
					actorId,
					releaseId,
					trackName,
					artistName,
					albumName,
					normalizedArtistKey,
					normalizedTrackKey,
					recordingMbid: cleanRecordingMbid,
					durationMs: input.durationMs ?? null,
					visibility,
					source: input.source ?? 'listenbrainz',
					listenedAt,
					apActivityUri: input.apActivityUri ?? null,
					atprotoUri: input.atprotoUri ?? null
				})
				.onConflictDoNothing()
				.returning({ id: scrobbles.id })
				.get();

			if (!inserted) {
				return {
					status: 'duplicate' as const,
					apActivityUri: input.apActivityUri ?? null
				};
			}

			return {
				status: 'recorded' as const,
				scrobbleId: inserted.id,
				releaseId,
				releaseCoverUrl
			};
		},
		{ behavior: 'immediate' }
	);

	if (pendingArtworkLookup) {
		const { id, force } = pendingArtworkLookup as { id: string; force: boolean };
		void resolveReleaseArtwork(id, { force });
	}

	if (txResult.status === 'duplicate') {
		return {
			status: 'duplicate',
			scrobbleId: txResult.scrobbleId,
			apActivityUri: txResult.apActivityUri
		};
	}

	const insertedId = txResult.scrobbleId;
	const releaseId = txResult.releaseId;
	const releaseCoverUrl = txResult.releaseCoverUrl;

	let apActivityUri = input.apActivityUri ?? null;

	if (
		!input.skipFederation &&
		federationHook &&
		process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1'
	) {
		try {
			apActivityUri = await federationHook({
				scrobbleId: insertedId,
				actorId,
				trackName,
				artistName,
				albumName,
				durationMs: input.durationMs ?? null,
				releaseMbid: cleanReleaseMbid,
				recordingMbid: cleanRecordingMbid,
				visibility,
				listenedAt
			});
			if (apActivityUri) {
				await db.update(scrobbles).set({ apActivityUri }).where(eq(scrobbles.id, insertedId));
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
		// Dispatch outbound ATProto PDS mirroring asynchronously so ingestion never stalls on remote PDS latency
		void mirrorHook({
			scrobbleId: insertedId,
			actorId,
			trackName,
			artistName,
			albumName,
			durationMs: input.durationMs ?? null,
			releaseMbid: cleanReleaseMbid,
			recordingMbid: cleanRecordingMbid,
			visibility,
			listenedAt,
			source: input.source ?? 'listenbrainz'
		}).catch(() => {});
	}

	const isRecentPlay = Date.now() - listenedAt.getTime() <= 15 * 60 * 1000;
	if (
		!input.skipStream &&
		isRecentPlay &&
		visibility === 'public' &&
		getStreamSubscriberCount() > 0
	) {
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
				id: insertedId,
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
		scrobbleId: insertedId,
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
			coverUrl: releases.coverUrl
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
			coverUrl: releases.coverUrl,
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

/**
 * Idempotently populates `normalized_artist_key` for existing scrobbles where the column is empty
 * or null. Groups by distinct `artist_name` so `normalizeKeyPart` runs once per unique raw artist.
 */
export function backfillNormalizedArtistKeys(): number {
	const missingCondition = or(
		isNull(scrobbles.normalizedArtistKey),
		eq(scrobbles.normalizedArtistKey, '')
	);
	const distinctArtists = db
		.selectDistinct({ artistName: scrobbles.artistName })
		.from(scrobbles)
		.where(and(missingCondition, sql`trim(${scrobbles.artistName}) != ''`))
		.all();

	if (distinctArtists.length === 0) return 0;

	let updated = 0;
	db.transaction(
		(tx) => {
			for (const { artistName } of distinctArtists) {
				const normalizedArtistKey = normalizeKeyPart(artistName);
				if (!normalizedArtistKey) continue;
				const result = tx
					.update(scrobbles)
					.set({ normalizedArtistKey })
					.where(and(eq(scrobbles.artistName, artistName), missingCondition))
					.run();
				updated += result.changes;
			}
		},
		{ behavior: 'immediate' }
	);

	return updated;
}
