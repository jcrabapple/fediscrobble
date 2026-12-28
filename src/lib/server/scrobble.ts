import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from './db';
import {
	actors,
	apiTokens,
	localAccounts,
	nowPlaying,
	releases,
	scrobbles,
	trackFeedback
} from './db/schema';
import { hashScrobbleToken } from './auth';
import {
	isReleaseArtworkEligible,
	lookupTrackArtwork,
	normalizeAlbumKey,
	normalizeKeyPart,
	normalizeTrackKey,
	queueMissingArtworkLookups,
	resolveReleaseArtwork
} from './metadata';
import { getStreamSubscriberCount, publishPublicListen } from './stream';
import {
	buildListeningActivitySummary,
	resolveActivityGranularity,
	type ActivityGranularity,
	type ListeningActivitySummary,
	type ProfileChartAlbumItem,
	type ProfileChartArtistItem,
	type ProfileChartCategory,
	type ProfileChartPageResult,
	type ProfileChartTotals,
	type ProfileChartTrackItem
} from '#lib/listening-activity';
import {
	getStatsPeriodAltLabel,
	getStatsPeriodCaptionLabel,
	getStatsPeriodLabel,
	getStatsPeriodSince,
	getStatsPeriodTitleLabel,
	parseStatsPeriod,
	STATS_PERIODS,
	type StatsPeriod
} from '#lib/stats-period';

export const DEDUP_WINDOW_MS = 120_000;
export const DEFAULT_BATCH_CHUNK_SIZE = 200;
export const MAX_BATCH_CHUNK_SIZE = 1000;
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

export interface BatchScrobbleOptions {
	chunkSize?: number;
	skipArtworkLookup?: boolean;
	skipFederation?: boolean;
	skipStream?: boolean;
}

export interface BatchScrobbleResult {
	results: ScrobbleResult[];
	recorded: number;
	duplicates: number;
	lastScrobbleId: string | null;
}

export class BatchScrobbleError extends Error {
	readonly rowIndex: number;
	readonly artistName: string;
	readonly trackName: string;

	constructor(rowIndex: number, artistName: string, trackName: string, cause: unknown) {
		const causeMessage = cause instanceof Error ? cause.message : String(cause);
		super(
			`Failed to record scrobble at row ${rowIndex} (${artistName} - ${trackName}): ${causeMessage}`,
			{ cause }
		);
		this.name = 'BatchScrobbleError';
		this.rowIndex = rowIndex;
		this.artistName = artistName;
		this.trackName = trackName;
	}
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

export type ScrobbleFederationHook = (payload: FederatedScrobblePayload) => Promise<string | null>;
export type ScrobbleBatchFederationHook = (
	payloads: FederatedScrobblePayload[]
) => Promise<Array<{ scrobbleId: string; apActivityUri: string | null }>>;

let federationHook: ScrobbleFederationHook | null = null;
let batchFederationHook: ScrobbleBatchFederationHook | null = null;

export function registerScrobbleFederationHook(
	hook: ScrobbleFederationHook | null,
	batchHook?: ScrobbleBatchFederationHook | null
): () => void {
	const prevHook = federationHook;
	const prevBatchHook = batchFederationHook;
	federationHook = hook;
	batchFederationHook = batchHook ?? null;
	return () => {
		federationHook = prevHook;
		batchFederationHook = prevBatchHook;
	};
}

export type ScrobbleMirrorHook = (
	payload: FederatedScrobblePayload & { source: string }
) => Promise<void>;
let mirrorHook: ScrobbleMirrorHook | null = null;

export function registerScrobbleMirrorHook(hook: ScrobbleMirrorHook | null): () => void {
	const prevHook = mirrorHook;
	mirrorHook = hook;
	return () => {
		mirrorHook = prevHook;
	};
}

function dispatchSingleFederation(payload: FederatedScrobblePayload): void {
	if (!federationHook || process.env.FEDISCROBBLE_DISABLE_FEDERATION === '1') return;
	const hook = federationHook;
	void Promise.resolve()
		.then(() => hook(payload))
		.then((apUri) => {
			if (apUri) {
				db.update(scrobbles)
					.set({ apActivityUri: apUri })
					.where(eq(scrobbles.id, payload.scrobbleId))
					.run();
			}
		})
		.catch((err) => {
			console.error('[federation] background scrobble dispatch failed:', err);
		});
}

function dispatchBatchFederation(payloads: FederatedScrobblePayload[]): void {
	if (payloads.length === 0 || process.env.FEDISCROBBLE_DISABLE_FEDERATION === '1') return;
	if (!batchFederationHook && !federationHook) return;

	const runBatch = batchFederationHook;
	const runSingle = federationHook;

	void Promise.resolve()
		.then(async () => {
			const updates: Array<{ scrobbleId: string; apActivityUri: string }> = [];
			if (runBatch) {
				const outcomes = await runBatch(payloads);
				for (const item of outcomes) {
					if (item.apActivityUri) {
						updates.push({ scrobbleId: item.scrobbleId, apActivityUri: item.apActivityUri });
					}
				}
			} else if (runSingle) {
				for (const payload of payloads) {
					try {
						const apUri = await runSingle(payload);
						if (apUri) {
							updates.push({ scrobbleId: payload.scrobbleId, apActivityUri: apUri });
						}
					} catch (err) {
						console.error('[federation] background scrobble dispatch failed:', err);
					}
				}
			}

			if (updates.length > 0) {
				db.transaction(
					(tx) => {
						for (const item of updates) {
							tx.update(scrobbles)
								.set({ apActivityUri: item.apActivityUri })
								.where(eq(scrobbles.id, item.scrobbleId))
								.run();
						}
					},
					{ behavior: 'immediate' }
				);
			}
		})
		.catch((err) => {
			console.error('[federation] background batch dispatch failed:', err);
		});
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

type ScrobbleTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface CachedRelease {
	id: string;
	mbid: string | null;
	coverUrl: string | null;
	artworkCheckedAt: Date | null;
	metadataJson: string | null;
}

interface NormalizedScrobbleInput {
	trackName: string;
	artistName: string;
	albumName: string;
	listenedAt: Date;
	visibility: ScrobbleVisibility;
	normalizedArtistKey: string;
	normalizedTrackKey: string;
	cleanReleaseMbid: string | null;
	cleanRecordingMbid: string | null;
	durationMs: number | null;
	source: string;
	apActivityUri: string | null;
	atprotoUri: string | null;
	windowStart: Date;
	windowEnd: Date;
}

interface InsertScrobbleInTxResult {
	status: 'recorded' | 'duplicate';
	scrobbleId?: string;
	releaseId?: string | null;
	releaseCoverUrl?: string | null;
	apActivityUri?: string | null;
	pendingArtworkLookup?: { id: string; force: boolean };
}

function normalizeScrobbleInput(input: ScrobbleInput, nowMs: number): NormalizedScrobbleInput {
	const trackName = input.trackName.trim().slice(0, 300);
	const artistName = input.artistName.trim().slice(0, 300);
	const albumName = (input.albumName ?? '').trim().slice(0, 300);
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

	return {
		trackName,
		artistName,
		albumName,
		listenedAt,
		visibility,
		normalizedArtistKey,
		normalizedTrackKey,
		cleanReleaseMbid,
		cleanRecordingMbid,
		durationMs: input.durationMs ?? null,
		source: input.source ?? 'listenbrainz',
		apActivityUri: input.apActivityUri ?? null,
		atprotoUri: input.atprotoUri ?? null,
		windowStart,
		windowEnd
	};
}

function createScrobblePreparedStatements() {
	return {
		selectByApUri: db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(eq(scrobbles.apActivityUri, sql.placeholder('apActivityUri')))
			.limit(1)
			.prepare(),
		selectByAtprotoUri: db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(eq(scrobbles.atprotoUri, sql.placeholder('atprotoUri')))
			.limit(1)
			.prepare(),
		selectDedup: db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(
				and(
					eq(scrobbles.actorId, sql.placeholder('actorId')),
					eq(scrobbles.normalizedTrackKey, sql.placeholder('normalizedTrackKey')),
					gte(scrobbles.listenedAt, sql.placeholder('windowStart')),
					lte(scrobbles.listenedAt, sql.placeholder('windowEnd'))
				)
			)
			.limit(1)
			.prepare(),
		insertRelease: db
			.insert(releases)
			.values({
				id: sql.placeholder('id'),
				mbid: sql.placeholder('mbid'),
				artistName: sql.placeholder('artistName'),
				albumName: sql.placeholder('albumName'),
				normalizedKey: sql.placeholder('normalizedKey')
			})
			.onConflictDoNothing({ target: releases.normalizedKey })
			.prepare(),
		selectReleaseByNormKey: db
			.select()
			.from(releases)
			.where(eq(releases.normalizedKey, sql.placeholder('normalizedKey')))
			.limit(1)
			.prepare(),
		updateReleaseMbid: db
			.update(releases)
			.set({ mbid: sql<string>`${sql.placeholder('mbid')}` })
			.where(eq(releases.id, sql.placeholder('id')))
			.prepare(),
		insertScrobble: db
			.insert(scrobbles)
			.values({
				id: sql.placeholder('id'),
				actorId: sql.placeholder('actorId'),
				releaseId: sql.placeholder('releaseId'),
				trackName: sql.placeholder('trackName'),
				artistName: sql.placeholder('artistName'),
				albumName: sql.placeholder('albumName'),
				normalizedArtistKey: sql.placeholder('normalizedArtistKey'),
				normalizedTrackKey: sql.placeholder('normalizedTrackKey'),
				recordingMbid: sql.placeholder('recordingMbid'),
				durationMs: sql.placeholder('durationMs'),
				visibility: sql.placeholder('visibility'),
				source: sql.placeholder('source'),
				listenedAt: sql.placeholder('listenedAt'),
				apActivityUri: sql.placeholder('apActivityUri'),
				atprotoUri: sql.placeholder('atprotoUri')
			})
			.onConflictDoNothing()
			.returning({ id: scrobbles.id })
			.prepare()
	};
}

type ScrobblePreparedStatements = ReturnType<typeof createScrobblePreparedStatements>;
let preparedStatements: ScrobblePreparedStatements | null = null;

function getScrobbleStatements(): ScrobblePreparedStatements {
	if (!preparedStatements) {
		preparedStatements = createScrobblePreparedStatements();
	}
	return preparedStatements;
}

function upsertReleaseSync(
	_tx: ScrobbleTx | typeof db,
	artistName: string,
	albumName: string,
	releaseMbid?: string | null,
	releaseCache?: Map<string, CachedRelease>
): { id: string; coverUrl: string | null; shouldResolveArtwork: boolean; forceArtwork: boolean } {
	const stmts = getScrobbleStatements();
	const cleanMbid = releaseMbid?.trim() || null;
	const normalizedKey = normalizeAlbumKey(artistName, albumName);

	const cached = releaseCache?.get(normalizedKey);
	if (cached) {
		let populatedMbid = false;
		if (cleanMbid && !cached.mbid) {
			stmts.updateReleaseMbid.run({ mbid: cleanMbid, id: cached.id });
			cached.mbid = cleanMbid;
			populatedMbid = true;
		}
		const shouldResolveArtwork =
			!cached.coverUrl && (populatedMbid || isReleaseArtworkEligible(cached));
		return {
			id: cached.id,
			coverUrl: cached.coverUrl,
			shouldResolveArtwork,
			forceArtwork: populatedMbid
		};
	}

	let existing = stmts.selectReleaseByNormKey.get({ normalizedKey });
	if (!existing) {
		stmts.insertRelease.run({
			id: crypto.randomUUID(),
			mbid: cleanMbid,
			artistName,
			albumName,
			normalizedKey
		});
		existing = stmts.selectReleaseByNormKey.get({ normalizedKey });
	}

	if (!existing) {
		throw new Error('Failed to upsert release');
	}

	let populatedMbid = false;
	let finalMbid = existing.mbid ?? null;
	if (cleanMbid && !existing.mbid) {
		stmts.updateReleaseMbid.run({ mbid: cleanMbid, id: existing.id });
		populatedMbid = true;
		finalMbid = cleanMbid;
	}

	const coverUrl = existing.coverUrl ?? null;
	if (releaseCache) {
		releaseCache.set(normalizedKey, {
			id: existing.id,
			mbid: finalMbid,
			coverUrl,
			artworkCheckedAt: existing.artworkCheckedAt ?? null,
			metadataJson: existing.metadataJson ?? null
		});
	}

	const shouldResolveArtwork = !coverUrl && (populatedMbid || isReleaseArtworkEligible(existing));

	return {
		id: existing.id,
		coverUrl,
		shouldResolveArtwork,
		forceArtwork: populatedMbid
	};
}

function insertScrobbleInTx(
	tx: ScrobbleTx,
	actorId: string,
	normalized: NormalizedScrobbleInput,
	releaseCache?: Map<string, CachedRelease>
): InsertScrobbleInTxResult {
	const stmts = getScrobbleStatements();

	if (normalized.apActivityUri) {
		const existingByUri = stmts.selectByApUri.get({
			apActivityUri: normalized.apActivityUri
		});
		if (existingByUri) {
			return {
				status: 'duplicate',
				scrobbleId: existingByUri.id,
				apActivityUri: normalized.apActivityUri
			};
		}
	}

	if (normalized.atprotoUri) {
		const existingByAtUri = stmts.selectByAtprotoUri.get({
			atprotoUri: normalized.atprotoUri
		});
		if (existingByAtUri) {
			return {
				status: 'duplicate',
				scrobbleId: existingByAtUri.id,
				apActivityUri: normalized.apActivityUri
			};
		}
	}

	const duplicate = stmts.selectDedup.get({
		actorId,
		normalizedTrackKey: normalized.normalizedTrackKey,
		windowStart: normalized.windowStart.getTime(),
		windowEnd: normalized.windowEnd.getTime()
	});

	if (duplicate) {
		return { status: 'duplicate', scrobbleId: duplicate.id };
	}

	let releaseId: string | null = null;
	let releaseCoverUrl: string | null = null;
	let pendingArtworkLookup: { id: string; force: boolean } | undefined;
	if (normalized.albumName) {
		const release = upsertReleaseSync(
			tx,
			normalized.artistName,
			normalized.albumName,
			normalized.cleanReleaseMbid,
			releaseCache
		);
		releaseId = release.id;
		releaseCoverUrl = release.coverUrl;
		if (release.shouldResolveArtwork) {
			pendingArtworkLookup = { id: release.id, force: release.forceArtwork };
		}
	}

	const inserted = stmts.insertScrobble.get({
		id: crypto.randomUUID(),
		actorId,
		releaseId,
		trackName: normalized.trackName,
		artistName: normalized.artistName,
		albumName: normalized.albumName,
		normalizedArtistKey: normalized.normalizedArtistKey,
		normalizedTrackKey: normalized.normalizedTrackKey,
		recordingMbid: normalized.cleanRecordingMbid,
		durationMs: normalized.durationMs,
		visibility: normalized.visibility,
		source: normalized.source,
		listenedAt: normalized.listenedAt,
		apActivityUri: normalized.apActivityUri,
		atprotoUri: normalized.atprotoUri
	});

	if (!inserted) {
		return {
			status: 'duplicate',
			apActivityUri: normalized.apActivityUri
		};
	}

	return {
		status: 'recorded',
		scrobbleId: inserted.id,
		releaseId,
		releaseCoverUrl,
		pendingArtworkLookup
	};
}

function yieldToEventLoop(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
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

	if (!albumName && !coverUrl && process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH !== '1') {
		void lookupTrackArtwork(artistName, trackName)
			.then(async (trackCoverUrl) => {
				if (!trackCoverUrl) return;
				await db
					.update(nowPlaying)
					.set({ coverUrl: trackCoverUrl })
					.where(
						and(
							eq(nowPlaying.actorId, actorId),
							isNull(nowPlaying.coverUrl),
							eq(nowPlaying.artistName, artistName),
							eq(nowPlaying.trackName, trackName)
						)
					);
			})
			.catch(() => {});
	}
}

export async function recordScrobble(
	actorId: string,
	input: ScrobbleInput
): Promise<ScrobbleResult> {
	const normalized = normalizeScrobbleInput(input, Date.now());
	const {
		trackName,
		artistName,
		albumName,
		listenedAt,
		visibility,
		cleanReleaseMbid,
		cleanRecordingMbid
	} = normalized;

	const txResult = db.transaction((tx) => insertScrobbleInTx(tx, actorId, normalized), {
		behavior: 'immediate'
	});

	if (txResult.pendingArtworkLookup) {
		const { id, force } = txResult.pendingArtworkLookup;
		void resolveReleaseArtwork(id, { force });
	}

	if (txResult.status === 'duplicate') {
		return {
			status: 'duplicate',
			scrobbleId: txResult.scrobbleId,
			apActivityUri: txResult.apActivityUri
		};
	}

	const insertedId = txResult.scrobbleId!;
	const releaseId = txResult.releaseId ?? null;
	const releaseCoverUrl = txResult.releaseCoverUrl ?? null;

	const apActivityUri = input.apActivityUri ?? null;

	if (!input.skipFederation) {
		// Dispatch outbound ActivityPub federation asynchronously so ingestion never stalls on fan-out
		dispatchSingleFederation({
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

export interface UpdateScrobbleMetadataInput {
	trackName: string;
	artistName: string;
	albumName?: string;
}

export type UpdateScrobbleMetadataResult =
	| {
			status: 'updated';
			scrobble: {
				id: string;
				trackName: string;
				artistName: string;
				albumName: string;
				normalizedArtistKey: string;
				normalizedTrackKey: string;
				releaseId: string | null;
			};
	  }
	| { status: 'not_found' }
	| { status: 'forbidden' }
	| { status: 'invalid'; error: string };

export const MAX_SCROBBLE_FIELD_LENGTH = 300;

export function updateScrobbleMetadata(
	actorId: string,
	scrobbleId: string,
	input: UpdateScrobbleMetadataInput
): UpdateScrobbleMetadataResult {
	const trackName = input.trackName.trim();
	const artistName = input.artistName.trim();
	const albumName = (input.albumName ?? '').trim();

	if (!trackName) {
		return { status: 'invalid', error: 'Track name is required.' };
	}
	if (trackName.length > MAX_SCROBBLE_FIELD_LENGTH) {
		return {
			status: 'invalid',
			error: `Track name must be ${MAX_SCROBBLE_FIELD_LENGTH} characters or fewer.`
		};
	}
	if (!artistName) {
		return { status: 'invalid', error: 'Artist name is required.' };
	}
	if (artistName.length > MAX_SCROBBLE_FIELD_LENGTH) {
		return {
			status: 'invalid',
			error: `Artist name must be ${MAX_SCROBBLE_FIELD_LENGTH} characters or fewer.`
		};
	}
	if (albumName.length > MAX_SCROBBLE_FIELD_LENGTH) {
		return {
			status: 'invalid',
			error: `Album name must be ${MAX_SCROBBLE_FIELD_LENGTH} characters or fewer.`
		};
	}

	const normalizedArtistKey = normalizeKeyPart(artistName);
	const normalizedTrackKey = normalizeTrackKey(artistName, trackName);

	let pendingArtworkLookup: { id: string; force: boolean } | undefined;

	const txResult = db.transaction(
		(tx): UpdateScrobbleMetadataResult => {
			const existing = tx
				.select({
					id: scrobbles.id,
					actorId: scrobbles.actorId
				})
				.from(scrobbles)
				.where(eq(scrobbles.id, scrobbleId))
				.limit(1)
				.get();

			if (!existing) {
				return { status: 'not_found' };
			}
			if (existing.actorId !== actorId) {
				return { status: 'forbidden' };
			}

			let releaseId: string | null = null;
			if (albumName) {
				const release = upsertReleaseSync(tx, artistName, albumName);
				releaseId = release.id;
				if (release.shouldResolveArtwork) {
					pendingArtworkLookup = { id: release.id, force: release.forceArtwork };
				}
			}

			tx.update(scrobbles)
				.set({
					trackName,
					artistName,
					albumName,
					normalizedArtistKey,
					normalizedTrackKey,
					releaseId
				})
				.where(and(eq(scrobbles.id, scrobbleId), eq(scrobbles.actorId, actorId)))
				.run();

			return {
				status: 'updated',
				scrobble: {
					id: existing.id,
					trackName,
					artistName,
					albumName,
					normalizedArtistKey,
					normalizedTrackKey,
					releaseId
				}
			};
		},
		{ behavior: 'immediate' }
	);

	if (pendingArtworkLookup) {
		void resolveReleaseArtwork(pendingArtworkLookup.id, { force: pendingArtworkLookup.force });
	}

	return txResult;
}

export async function recordScrobblesBatch(
	actorId: string,
	inputs: ScrobbleInput[],
	options?: BatchScrobbleOptions
): Promise<BatchScrobbleResult> {
	if (inputs.length === 0) {
		return {
			results: [],
			recorded: 0,
			duplicates: 0,
			lastScrobbleId: null
		};
	}

	const requestedChunkSize = options?.chunkSize ?? DEFAULT_BATCH_CHUNK_SIZE;
	const chunkSize = Number.isFinite(requestedChunkSize)
		? Math.max(1, Math.min(MAX_BATCH_CHUNK_SIZE, Math.floor(requestedChunkSize)))
		: DEFAULT_BATCH_CHUNK_SIZE;

	const results: ScrobbleResult[] = [];
	let recorded = 0;
	let duplicates = 0;
	let lastScrobbleId: string | null = null;
	const pendingFederations: FederatedScrobblePayload[] = [];
	const pendingMirrors: Array<FederatedScrobblePayload & { source: string }> = [];
	const pendingStreamPublishes: Array<{
		id: string;
		track: string;
		artist: string;
		album: string;
		cover_url: string | null;
		listened_at: string;
		source: string;
	}> = [];

	for (let chunkStart = 0; chunkStart < inputs.length; chunkStart += chunkSize) {
		const chunkEnd = Math.min(chunkStart + chunkSize, inputs.length);
		const pendingArtworkLookups = new Map<string, boolean>();
		const chunkFederations: FederatedScrobblePayload[] = [];
		const chunkMirrors: Array<FederatedScrobblePayload & { source: string }> = [];
		const chunkStreamPublishes: typeof pendingStreamPublishes = [];

		const chunkResults = db.transaction(
			(tx) => {
				const releaseCache = new Map<string, CachedRelease>();
				const perRowResults: ScrobbleResult[] = [];
				const nowMs = Date.now();

				for (let rowIndex = chunkStart; rowIndex < chunkEnd; rowIndex += 1) {
					const input = inputs[rowIndex];
					const normalized = normalizeScrobbleInput(input, nowMs);
					let rowOutcome: InsertScrobbleInTxResult;
					try {
						rowOutcome = insertScrobbleInTx(tx, actorId, normalized, releaseCache);
					} catch (err) {
						throw new BatchScrobbleError(
							rowIndex,
							normalized.artistName,
							normalized.trackName,
							err
						);
					}

					if (!options?.skipArtworkLookup && rowOutcome.pendingArtworkLookup) {
						const { id, force } = rowOutcome.pendingArtworkLookup;
						const prevForce = pendingArtworkLookups.get(id) ?? false;
						pendingArtworkLookups.set(id, prevForce || force);
					}

					if (rowOutcome.status === 'duplicate') {
						perRowResults.push({
							status: 'duplicate',
							scrobbleId: rowOutcome.scrobbleId,
							apActivityUri: rowOutcome.apActivityUri
						});
					} else {
						const scrobbleId = rowOutcome.scrobbleId!;
						perRowResults.push({
							status: 'recorded',
							scrobbleId,
							releaseId: rowOutcome.releaseId,
							apActivityUri: normalized.apActivityUri
						});

						const skipFed = Boolean(options?.skipFederation || input.skipFederation);
						if (!skipFed) {
							const payload: FederatedScrobblePayload = {
								scrobbleId,
								actorId,
								trackName: normalized.trackName,
								artistName: normalized.artistName,
								albumName: normalized.albumName,
								durationMs: normalized.durationMs,
								releaseMbid: normalized.cleanReleaseMbid,
								recordingMbid: normalized.cleanRecordingMbid,
								visibility: normalized.visibility,
								listenedAt: normalized.listenedAt
							};
							chunkFederations.push(payload);
							if (normalized.visibility === 'public' && normalized.source !== 'atproto') {
								chunkMirrors.push({ ...payload, source: normalized.source });
							}
						}

						const skipStream = Boolean(options?.skipStream || input.skipStream);
						const isRecentPlay = nowMs - normalized.listenedAt.getTime() <= 15 * 60 * 1000;
						if (!skipStream && isRecentPlay && normalized.visibility === 'public') {
							chunkStreamPublishes.push({
								id: scrobbleId,
								track: normalized.trackName,
								artist: normalized.artistName,
								album: normalized.albumName,
								cover_url: rowOutcome.releaseCoverUrl ?? null,
								listened_at: normalized.listenedAt.toISOString(),
								source: normalized.source
							});
						}
					}
				}

				return perRowResults;
			},
			{ behavior: 'immediate' }
		);

		for (const [releaseId, force] of pendingArtworkLookups) {
			void resolveReleaseArtwork(releaseId, { force });
		}

		for (const rowResult of chunkResults) {
			results.push(rowResult);
			if (rowResult.scrobbleId) {
				lastScrobbleId = rowResult.scrobbleId;
			}
			if (rowResult.status === 'recorded') {
				recorded += 1;
			} else {
				duplicates += 1;
			}
		}

		if (chunkFederations.length > 0) {
			pendingFederations.push(...chunkFederations);
		}
		if (chunkMirrors.length > 0) {
			pendingMirrors.push(...chunkMirrors);
		}
		if (chunkStreamPublishes.length > 0) {
			pendingStreamPublishes.push(...chunkStreamPublishes);
		}

		if (chunkEnd < inputs.length) {
			await yieldToEventLoop();
		}
	}

	if (pendingFederations.length > 0) {
		dispatchBatchFederation(pendingFederations);
	}

	if (
		pendingMirrors.length > 0 &&
		mirrorHook &&
		process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1'
	) {
		const hook = mirrorHook;
		void Promise.resolve()
			.then(async () => {
				for (const item of pendingMirrors) {
					try {
						await hook(item);
					} catch {
						// Best-effort outbound ATProto mirroring
					}
				}
			})
			.catch(() => {});
	}

	if (pendingStreamPublishes.length > 0 && getStreamSubscriberCount() > 0) {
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
			const actorPayload = {
				handle: actorRow.handle,
				display_name: actorRow.displayName || actorRow.handle,
				uri: actorRow.uri
			};
			for (const item of pendingStreamPublishes) {
				publishPublicListen({
					...item,
					actor: actorPayload
				});
			}
		}
	}

	return {
		results,
		recorded,
		duplicates,
		lastScrobbleId
	};
}

export {
	getStatsPeriodAltLabel,
	getStatsPeriodCaptionLabel,
	getStatsPeriodLabel,
	getStatsPeriodSince,
	getStatsPeriodTitleLabel,
	parseStatsPeriod,
	STATS_PERIODS,
	type StatsPeriod
};

export interface RecentPagination {
	hasOlder: boolean;
	hasNewer: boolean;
	olderCursor: number | null;
	newerCursor: number | null;
	isCursorActive: boolean;
	oldestListenAt: Date | null;
}

export type {
	ProfileChartAlbumItem,
	ProfileChartArtistItem,
	ProfileChartCategory,
	ProfileChartPageResult,
	ProfileChartTotals,
	ProfileChartTrackItem
};

export const CHART_DRAWER_PAGE_SIZE = 25;
export const CHART_DRAWER_MAX_ENTITIES = 1000;

function getActivityBucketSqlExpr(granularity: ActivityGranularity) {
	switch (granularity) {
		case 'day':
			return sql<string>`strftime('%Y-%m-%d', ${scrobbles.listenedAt} / 1000, 'unixepoch')`;
		case 'week':
			return sql<string>`date(${scrobbles.listenedAt} / 1000, 'unixepoch', 'weekday 0', '-6 days')`;
		case 'month':
			return sql<string>`strftime('%Y-%m', ${scrobbles.listenedAt} / 1000, 'unixepoch')`;
		case 'year':
			return sql<string>`strftime('%Y', ${scrobbles.listenedAt} / 1000, 'unixepoch')`;
	}
}

export function escapeLikePattern(raw: string): string {
	return raw.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

export async function getProfileStats(
	actorId: string,
	period: StatsPeriod = '7d',
	options?: {
		includeFollowersOnly?: boolean;
		maxTs?: number | null;
		minTs?: number | null;
		recentLimit?: number;
		query?: string | null;
		fromDate?: Date | null;
		toDate?: Date | null;
		artist?: string | null;
		releaseId?: string | null;
		trackKey?: string | null;
		jumpOldest?: boolean;
	}
) {
	const now = new Date();
	const allowedVisibilities: ScrobbleVisibility[] = options?.includeFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const visibilityClause = and(
		eq(scrobbles.actorId, actorId),
		inArray(scrobbles.visibility, allowedVisibilities)
	);

	const since = getStatsPeriodSince(period, now);

	const periodFilter = since
		? and(visibilityClause, gte(scrobbles.listenedAt, since))
		: visibilityClause;

	const recentLimit = Math.min(100, Math.max(1, options?.recentLimit ?? 25));
	const maxTs =
		typeof options?.maxTs === 'number' && Number.isFinite(options.maxTs) && options.maxTs > 0
			? Math.floor(options.maxTs)
			: null;
	const minTs =
		typeof options?.minTs === 'number' && Number.isFinite(options.minTs) && options.minTs > 0
			? Math.floor(options.minTs)
			: null;
	const rawQuery = typeof options?.query === 'string' ? options.query.trim().slice(0, 100) : '';
	const fromDate =
		options?.fromDate instanceof Date && Number.isFinite(options.fromDate.getTime())
			? options.fromDate
			: null;
	const toDate =
		options?.toDate instanceof Date && Number.isFinite(options.toDate.getTime())
			? options.toDate
			: null;
	const rawArtist = typeof options?.artist === 'string' ? options.artist.trim().slice(0, 300) : '';
	const rawReleaseId =
		typeof options?.releaseId === 'string' ? options.releaseId.trim().slice(0, 100) : '';
	const rawTrackKey =
		typeof options?.trackKey === 'string' ? options.trackKey.trim().slice(0, 300) : '';

	// Scope by actorId, visibility, and time bounds first to leverage
	// scrobbles_actor_vis_time_idx, scrobbles_actor_vis_artist_time_idx,
	// scrobbles_actor_vis_release_idx, and scrobbles_dedup_idx.
	const filterConditions = [visibilityClause];
	if (rawArtist.length > 0) {
		const normalizedArtist = normalizeKeyPart(rawArtist);
		if (normalizedArtist.length > 0) {
			filterConditions.push(eq(scrobbles.normalizedArtistKey, normalizedArtist));
		} else {
			filterConditions.push(sql`lower(${scrobbles.artistName}) = ${rawArtist.toLowerCase()}`);
		}
	}
	if (rawReleaseId.length > 0) {
		filterConditions.push(eq(scrobbles.releaseId, rawReleaseId));
	}
	if (rawTrackKey.length > 0) {
		filterConditions.push(eq(scrobbles.normalizedTrackKey, rawTrackKey));
	}
	if (fromDate !== null) {
		filterConditions.push(gte(scrobbles.listenedAt, fromDate));
	}
	if (toDate !== null) {
		filterConditions.push(lte(scrobbles.listenedAt, toDate));
	}
	if (rawQuery.length > 0) {
		const likePattern = `%${escapeLikePattern(rawQuery.toLowerCase())}%`;
		const textMatchers = [
			sql`lower(${scrobbles.artistName}) LIKE ${likePattern} ESCAPE '\\'`,
			sql`lower(${scrobbles.trackName}) LIKE ${likePattern} ESCAPE '\\'`,
			sql`lower(${scrobbles.albumName}) LIKE ${likePattern} ESCAPE '\\'`
		];
		if (!/[%_\\]/.test(rawQuery)) {
			const normalizedQuery = normalizeKeyPart(rawQuery);
			if (normalizedQuery.length > 0) {
				const normalizedPattern = `%${escapeLikePattern(normalizedQuery)}%`;
				textMatchers.unshift(
					eq(scrobbles.normalizedArtistKey, normalizedQuery),
					sql`${scrobbles.normalizedArtistKey} LIKE ${normalizedPattern} ESCAPE '\\'`
				);
			}
		}
		const searchClause = or(...textMatchers);
		if (searchClause) {
			filterConditions.push(searchClause);
		}
	}

	const filterClause = and(...filterConditions);

	const recentConditions = [...filterConditions];
	if (maxTs !== null) {
		// Exclusive upper bound (< max_ts seconds), aligned with getLbUserListens
		recentConditions.push(lte(scrobbles.listenedAt, new Date(maxTs * 1000 - 1)));
	}
	if (minTs !== null) {
		// Exclusive lower bound (> min_ts seconds), aligned with getLbUserListens
		recentConditions.push(gte(scrobbles.listenedAt, new Date((minTs + 1) * 1000)));
	}

	const isForwardFromMinTs = minTs !== null && maxTs === null;
	const isJumpOldest = Boolean(options?.jumpOldest) && maxTs === null && minTs === null;
	const isAscending = isForwardFromMinTs || isJumpOldest;

	const [currentRow] = await db
		.select({
			actorId: nowPlaying.actorId,
			releaseId: nowPlaying.releaseId,
			trackName: nowPlaying.trackName,
			artistName: nowPlaying.artistName,
			albumName: nowPlaying.albumName,
			coverUrl: nowPlaying.coverUrl,
			releaseCoverUrl: releases.coverUrl,
			visibility: nowPlaying.visibility,
			expiresAt: nowPlaying.expiresAt
		})
		.from(nowPlaying)
		.leftJoin(releases, eq(nowPlaying.releaseId, releases.id))
		.where(
			and(
				eq(nowPlaying.actorId, actorId),
				gte(nowPlaying.expiresAt, now),
				inArray(nowPlaying.visibility, allowedVisibilities)
			)
		)
		.limit(1);

	const current = currentRow
		? {
				actorId: currentRow.actorId,
				releaseId: currentRow.releaseId,
				trackName: currentRow.trackName,
				artistName: currentRow.artistName,
				albumName: currentRow.albumName,
				coverUrl: currentRow.coverUrl ?? currentRow.releaseCoverUrl ?? null,
				visibility: currentRow.visibility,
				expiresAt: currentRow.expiresAt
			}
		: null;

	const [rawRecent, bounds] = await Promise.all([
		db
			.select({
				id: scrobbles.id,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				normalizedTrackKey: scrobbles.normalizedTrackKey,
				recordingMbid: scrobbles.recordingMbid,
				visibility: scrobbles.visibility,
				source: scrobbles.source,
				listenedAt: scrobbles.listenedAt,
				releaseId: scrobbles.releaseId,
				coverUrl: releases.coverUrl
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(...recentConditions))
			.orderBy(
				isAscending ? asc(scrobbles.listenedAt) : desc(scrobbles.listenedAt),
				isAscending ? asc(scrobbles.id) : desc(scrobbles.id)
			)
			.limit(recentLimit),
		db
			.select({
				latest: sql<number | null>`max(${scrobbles.listenedAt})`,
				oldest: sql<number | null>`min(${scrobbles.listenedAt})`
			})
			.from(scrobbles)
			.where(filterClause)
			.then((r) => r[0] ?? { latest: null, oldest: null })
	]);

	const orderedRecent = isAscending ? [...rawRecent].reverse() : rawRecent;

	const trackKeys = [...new Set(orderedRecent.map((item) => item.normalizedTrackKey))];
	const lovedKeySet = new Set<string>();
	if (trackKeys.length > 0) {
		const lovedRows = await db
			.select({ normalizedTrackKey: trackFeedback.normalizedTrackKey })
			.from(trackFeedback)
			.where(
				and(
					eq(trackFeedback.actorId, actorId),
					eq(trackFeedback.score, 1),
					inArray(trackFeedback.visibility, allowedVisibilities),
					inArray(trackFeedback.normalizedTrackKey, trackKeys)
				)
			);
		for (const loved of lovedRows) {
			lovedKeySet.add(loved.normalizedTrackKey);
		}
	}

	const recent = orderedRecent.map((item) => ({
		...item,
		isLoved: lovedKeySet.has(item.normalizedTrackKey)
	}));

	const latestMs = bounds.latest !== null ? Number(bounds.latest) : null;
	const oldestMs = bounds.oldest !== null ? Number(bounds.oldest) : null;
	const newestOnPageSec =
		recent.length > 0 ? Math.floor(recent[0].listenedAt.getTime() / 1000) : null;
	const oldestOnPageSec =
		recent.length > 0 ? Math.floor(recent[recent.length - 1].listenedAt.getTime() / 1000) : null;

	const hasOlder =
		oldestOnPageSec !== null && oldestMs !== null && oldestMs < oldestOnPageSec * 1000;
	const hasNewer =
		newestOnPageSec !== null && latestMs !== null && latestMs >= (newestOnPageSec + 1) * 1000;

	const recentPagination: RecentPagination = {
		hasOlder,
		hasNewer,
		olderCursor: hasOlder ? oldestOnPageSec : null,
		newerCursor: hasNewer ? newestOnPageSec : null,
		isCursorActive: maxTs !== null || minTs !== null || isJumpOldest,
		oldestListenAt: oldestMs !== null ? new Date(oldestMs) : null
	};

	const earliestVisibleListenAt =
		period === 'all'
			? await db
					.select({ oldest: sql<number | null>`min(${scrobbles.listenedAt})` })
					.from(scrobbles)
					.where(visibilityClause)
					.then((rows) => {
						const raw = rows[0]?.oldest;
						return raw !== null && raw !== undefined ? new Date(Number(raw)) : null;
					})
			: null;

	const activityGranularity = resolveActivityGranularity(period, earliestVisibleListenAt, now);
	const activityBucketExpr = getActivityBucketSqlExpr(activityGranularity);

	const [topArtists, topAlbums, topTracks, countRow, chartTotalsRow, albumTotalRow, activityRows] =
		await Promise.all([
			db
				.select({
					artistName: scrobbles.artistName,
					playCount: sql<number>`count(*)`.as('play_count')
				})
				.from(scrobbles)
				.where(periodFilter)
				.groupBy(scrobbles.artistName)
				.orderBy(desc(sql`count(*)`), asc(scrobbles.artistName))
				.limit(10),
			db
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
				.orderBy(desc(sql`count(*)`), asc(releases.albumName))
				.limit(9),
			db
				.select({
					normalizedTrackKey: scrobbles.normalizedTrackKey,
					trackName: scrobbles.trackName,
					artistName: scrobbles.artistName,
					playCount: sql<number>`count(*)`.as('play_count')
				})
				.from(scrobbles)
				.where(periodFilter)
				.groupBy(scrobbles.normalizedTrackKey)
				.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
				.limit(10),
			db
				.select({ total: sql<number>`count(*)` })
				.from(scrobbles)
				.where(visibilityClause)
				.then((rows) => rows[0]),
			db
				.select({
					artists: sql<number>`count(distinct ${scrobbles.artistName})`,
					tracks: sql<number>`count(distinct ${scrobbles.normalizedTrackKey})`
				})
				.from(scrobbles)
				.where(periodFilter)
				.then((rows) => rows[0]),
			db
				.select({
					albums: sql<number>`count(distinct ${scrobbles.releaseId})`
				})
				.from(scrobbles)
				.where(and(periodFilter, isNotNull(scrobbles.releaseId)))
				.then((rows) => rows[0]),
			db
				.select({
					bucketKey: activityBucketExpr.as('bucket_key'),
					count: sql<number>`count(*)`.as('bucket_count')
				})
				.from(scrobbles)
				.where(periodFilter)
				.groupBy(activityBucketExpr)
		]);

	const countsByBucketKey = new Map<string, number>();
	for (const row of activityRows) {
		if (row.bucketKey) {
			countsByBucketKey.set(row.bucketKey, Number(row.count));
		}
	}

	const listeningActivity: ListeningActivitySummary = buildListeningActivitySummary({
		period,
		countsByBucketKey,
		earliestListenAt: earliestVisibleListenAt,
		now
	});

	const chartTotals: ProfileChartTotals = {
		artists: Number(chartTotalsRow?.artists ?? 0),
		albums: Number(albumTotalRow?.albums ?? 0),
		tracks: Number(chartTotalsRow?.tracks ?? 0)
	};

	const missingReleaseIds: string[] = [];
	if (current?.releaseId && !current.coverUrl) {
		missingReleaseIds.push(current.releaseId);
	}
	for (const album of topAlbums) {
		if (!album.coverUrl) missingReleaseIds.push(album.releaseId);
	}
	for (const item of recent) {
		if (item.releaseId && !item.coverUrl) missingReleaseIds.push(item.releaseId);
	}
	if (missingReleaseIds.length > 0) {
		queueMissingArtworkLookups(missingReleaseIds, 5);
	}

	return {
		nowPlaying: current ?? null,
		recentScrobbles: recent,
		recentPagination,
		topArtists,
		topAlbums,
		topTracks,
		chartTotals,
		listeningActivity,
		totalScrobbles: Number(countRow?.total ?? 0)
	};
}

export async function getProfileChartPage(
	actorId: string,
	options: {
		category: ProfileChartCategory;
		period?: StatsPeriod;
		page?: number;
		pageSize?: number;
		includeFollowersOnly?: boolean;
	}
): Promise<ProfileChartPageResult> {
	const period = options.period ?? '7d';
	const pageSize = Math.min(
		CHART_DRAWER_PAGE_SIZE,
		Math.max(1, Math.floor(options.pageSize ?? CHART_DRAWER_PAGE_SIZE))
	);
	const allowedVisibilities: ScrobbleVisibility[] = options.includeFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const visibilityClause = and(
		eq(scrobbles.actorId, actorId),
		inArray(scrobbles.visibility, allowedVisibilities)
	);
	const since = getStatsPeriodSince(period);
	const periodFilter = since
		? and(visibilityClause, gte(scrobbles.listenedAt, since))
		: visibilityClause;

	const requestedPage =
		typeof options.page === 'number' && Number.isFinite(options.page) && options.page >= 1
			? Math.floor(options.page)
			: 1;

	if (options.category === 'artists') {
		const [totalRow, topOne] = await Promise.all([
			db
				.select({ total: sql<number>`count(distinct ${scrobbles.artistName})` })
				.from(scrobbles)
				.where(periodFilter)
				.then((r) => r[0]),
			db
				.select({ playCount: sql<number>`count(*)`.as('play_count') })
				.from(scrobbles)
				.where(periodFilter)
				.groupBy(scrobbles.artistName)
				.orderBy(desc(sql`count(*)`), asc(scrobbles.artistName))
				.limit(1)
				.then((r) => r[0])
		]);

		const totalCount = Number(totalRow?.total ?? 0);
		const cappedTotalCount = Math.min(totalCount, CHART_DRAWER_MAX_ENTITIES);
		const totalPages = Math.max(1, Math.ceil(cappedTotalCount / pageSize));
		const page = Math.min(requestedPage, totalPages);
		const offset = (page - 1) * pageSize;
		const limit = Math.min(pageSize, Math.max(0, CHART_DRAWER_MAX_ENTITIES - offset));

		const rows =
			limit > 0 && cappedTotalCount > 0
				? await db
						.select({
							artistName: scrobbles.artistName,
							playCount: sql<number>`count(*)`.as('play_count')
						})
						.from(scrobbles)
						.where(periodFilter)
						.groupBy(scrobbles.artistName)
						.orderBy(desc(sql`count(*)`), asc(scrobbles.artistName))
						.limit(limit)
						.offset(offset)
				: [];

		return {
			category: 'artists',
			period,
			page,
			pageSize,
			totalCount,
			cappedTotalCount,
			totalPages,
			maxPlayCount: Number(topOne?.playCount ?? 0),
			items: rows.map((row, idx) => ({
				rank: offset + idx + 1,
				artistName: row.artistName,
				playCount: Number(row.playCount)
			}))
		};
	}

	if (options.category === 'albums') {
		const [totalRow, topOne] = await Promise.all([
			db
				.select({ total: sql<number>`count(distinct ${scrobbles.releaseId})` })
				.from(scrobbles)
				.where(and(periodFilter, isNotNull(scrobbles.releaseId)))
				.then((r) => r[0]),
			db
				.select({ playCount: sql<number>`count(*)`.as('play_count') })
				.from(scrobbles)
				.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(periodFilter)
				.groupBy(releases.id)
				.orderBy(desc(sql`count(*)`), asc(releases.albumName))
				.limit(1)
				.then((r) => r[0])
		]);

		const totalCount = Number(totalRow?.total ?? 0);
		const cappedTotalCount = Math.min(totalCount, CHART_DRAWER_MAX_ENTITIES);
		const totalPages = Math.max(1, Math.ceil(cappedTotalCount / pageSize));
		const page = Math.min(requestedPage, totalPages);
		const offset = (page - 1) * pageSize;
		const limit = Math.min(pageSize, Math.max(0, CHART_DRAWER_MAX_ENTITIES - offset));

		const rows =
			limit > 0 && cappedTotalCount > 0
				? await db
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
						.orderBy(desc(sql`count(*)`), asc(releases.albumName))
						.limit(limit)
						.offset(offset)
				: [];

		const missingReleaseIds = rows.filter((r) => !r.coverUrl).map((r) => r.releaseId);
		if (missingReleaseIds.length > 0) {
			queueMissingArtworkLookups(missingReleaseIds, 5);
		}

		return {
			category: 'albums',
			period,
			page,
			pageSize,
			totalCount,
			cappedTotalCount,
			totalPages,
			maxPlayCount: Number(topOne?.playCount ?? 0),
			items: rows.map((row, idx) => ({
				rank: offset + idx + 1,
				releaseId: row.releaseId,
				artistName: row.artistName,
				albumName: row.albumName,
				coverUrl: row.coverUrl,
				playCount: Number(row.playCount)
			}))
		};
	}

	const [totalRow, topOne] = await Promise.all([
		db
			.select({ total: sql<number>`count(distinct ${scrobbles.normalizedTrackKey})` })
			.from(scrobbles)
			.where(periodFilter)
			.then((r) => r[0]),
		db
			.select({ playCount: sql<number>`count(*)`.as('play_count') })
			.from(scrobbles)
			.where(periodFilter)
			.groupBy(scrobbles.normalizedTrackKey)
			.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
			.limit(1)
			.then((r) => r[0])
	]);

	const totalCount = Number(totalRow?.total ?? 0);
	const cappedTotalCount = Math.min(totalCount, CHART_DRAWER_MAX_ENTITIES);
	const totalPages = Math.max(1, Math.ceil(cappedTotalCount / pageSize));
	const page = Math.min(requestedPage, totalPages);
	const offset = (page - 1) * pageSize;
	const limit = Math.min(pageSize, Math.max(0, CHART_DRAWER_MAX_ENTITIES - offset));

	const rows =
		limit > 0 && cappedTotalCount > 0
			? await db
					.select({
						normalizedTrackKey: scrobbles.normalizedTrackKey,
						trackName: scrobbles.trackName,
						artistName: scrobbles.artistName,
						playCount: sql<number>`count(*)`.as('play_count')
					})
					.from(scrobbles)
					.where(periodFilter)
					.groupBy(scrobbles.normalizedTrackKey)
					.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
					.limit(limit)
					.offset(offset)
			: [];

	return {
		category: 'tracks',
		period,
		page,
		pageSize,
		totalCount,
		cappedTotalCount,
		totalPages,
		maxPlayCount: Number(topOne?.playCount ?? 0),
		items: rows.map((row, idx) => ({
			rank: offset + idx + 1,
			normalizedTrackKey: row.normalizedTrackKey,
			trackName: row.trackName,
			artistName: row.artistName,
			playCount: Number(row.playCount)
		}))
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

export interface CalendarMonthEntry {
	year: number;
	month: number;
	count: number;
}

export async function getActorCalendarMonths(
	actorId: string,
	includeFollowersOnly = false
): Promise<CalendarMonthEntry[]> {
	const allowedVisibilities: ScrobbleVisibility[] = includeFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const ymExpr = sql<string>`strftime('%Y-%m', ${scrobbles.listenedAt} / 1000, 'unixepoch')`;
	const rows = await db
		.select({
			ym: ymExpr.as('ym'),
			count: sql<number>`count(*)`.as('month_count')
		})
		.from(scrobbles)
		.where(and(eq(scrobbles.actorId, actorId), inArray(scrobbles.visibility, allowedVisibilities)))
		.groupBy(ymExpr)
		.orderBy(desc(ymExpr));

	const entries: CalendarMonthEntry[] = [];
	for (const row of rows) {
		if (!row.ym) continue;
		const match = /^(\d{4})-(\d{2})$/.exec(row.ym);
		if (!match) continue;
		entries.push({
			year: Number.parseInt(match[1], 10),
			month: Number.parseInt(match[2], 10),
			count: Number(row.count)
		});
	}
	return entries;
}
