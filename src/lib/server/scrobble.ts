import {
	and,
	asc,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lte,
	notInArray,
	or,
	sql
} from 'drizzle-orm';
import { db } from './db';
import {
	actors,
	apiTokens,
	entityMetadata,
	localAccounts,
	nowPlaying,
	obsessions,
	releases,
	scrobbles,
	systemMeta,
	trackFeedback,
	userTags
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
import {
	evaluateEditRulesBatch,
	evaluateEditRulesOnSample,
	getEnabledEditRulesForActor,
	recordMatchedEditRules,
	upsertRememberedExactRule,
	type EditRuleDto,
	type EditRuleEvaluationResult,
	type RuleSampleFields
} from './edit-rules';
import { normalizeIsrc, normalizeMbid } from './musicbrainz';
import { assertPublicHttpUrl } from './url';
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

export interface ArtistMbidCredit {
	name: string;
	mbid?: string | null;
}

export interface ScrobbleInput {
	trackName: string;
	artistName: string;
	albumName?: string;
	albumArtist?: string | null;
	durationMs?: number | null;
	releaseMbid?: string | null;
	recordingMbid?: string | null;
	trackMbId?: string | null;
	artistMbids?: ArtistMbidCredit[] | null;
	isrc?: string | null;
	originUrl?: string | null;
	mediaPlayer?: string | null;
	listenedAt?: Date;
	source?: string;
	visibility?: ScrobbleVisibility;
	apActivityUri?: string | null;
	atprotoUri?: string | null;
	atprotoAlphaUri?: string | null;
	skipFederation?: boolean;
	skipStream?: boolean;
	skipEditRules?: boolean;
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
	skipEditRules?: boolean;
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
	albumArtist?: string | null;
	durationMs: number | null;
	releaseMbid: string | null;
	recordingMbid: string | null;
	trackMbId?: string | null;
	artistMbids?: ArtistMbidCredit[] | null;
	isrc?: string | null;
	originUrl?: string | null;
	mediaPlayer?: string | null;
	visibility: ScrobbleVisibility;
	listenedAt: Date;
	apActivityUri?: string | null;
	atprotoUri?: string | null;
	atprotoAlphaUri?: string | null;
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

export type ScrobbleEditSyncHook = (payload: FederatedScrobblePayload) => Promise<void>;
export type ScrobbleDeleteSyncHook = (params: {
	actorId: string;
	apActivityUri?: string | null;
	atprotoUri?: string | null;
	atprotoAlphaUri?: string | null;
	visibility: string;
}) => Promise<void>;

let editMirrorHook: ScrobbleEditSyncHook | null = null;
let editFederationHook: ScrobbleEditSyncHook | null = null;
let deleteMirrorHook: ScrobbleDeleteSyncHook | null = null;
let deleteFederationHook: ScrobbleDeleteSyncHook | null = null;

export function registerScrobbleEditMirrorHook(hook: ScrobbleEditSyncHook | null): () => void {
	const prev = editMirrorHook;
	editMirrorHook = hook;
	return () => {
		editMirrorHook = prev;
	};
}

export function registerScrobbleEditFederationHook(hook: ScrobbleEditSyncHook | null): () => void {
	const prev = editFederationHook;
	editFederationHook = hook;
	return () => {
		editFederationHook = prev;
	};
}

export function registerScrobbleDeleteMirrorHook(hook: ScrobbleDeleteSyncHook | null): () => void {
	const prev = deleteMirrorHook;
	deleteMirrorHook = hook;
	return () => {
		deleteMirrorHook = prev;
	};
}

export function registerScrobbleDeleteFederationHook(
	hook: ScrobbleDeleteSyncHook | null
): () => void {
	const prev = deleteFederationHook;
	deleteFederationHook = hook;
	return () => {
		deleteFederationHook = prev;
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
	albumArtist: string | null;
	listenedAt: Date;
	visibility: ScrobbleVisibility;
	normalizedArtistKey: string;
	normalizedTrackKey: string;
	cleanReleaseMbid: string | null;
	cleanRecordingMbid: string | null;
	cleanTrackMbId: string | null;
	artistMbidsJson: string | null;
	artistMbids: ArtistMbidCredit[] | null;
	cleanIsrc: string | null;
	cleanOriginUrl: string | null;
	cleanMediaPlayer: string | null;
	durationMs: number | null;
	source: string;
	apActivityUri: string | null;
	atprotoUri: string | null;
	atprotoAlphaUri: string | null;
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

function sanitizeOptionalOriginUrl(raw: string | null | undefined): string | null {
	if (!raw || typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	try {
		const parsed = assertPublicHttpUrl(trimmed, 'origin URL');
		if (parsed.protocol !== 'https:') return null;
		return parsed.href;
	} catch {
		return null;
	}
}

function sanitizeArtistMbids(raw: ArtistMbidCredit[] | null | undefined): {
	list: ArtistMbidCredit[] | null;
	json: string | null;
} {
	if (!Array.isArray(raw) || raw.length === 0) return { list: null, json: null };
	const cleaned: ArtistMbidCredit[] = [];
	for (const entry of raw.slice(0, 20)) {
		if (!entry || typeof entry.name !== 'string') continue;
		const name = entry.name.trim().slice(0, 200);
		if (!name) continue;
		const mbid = entry.mbid ? normalizeMbid(entry.mbid) : null;
		cleaned.push(mbid ? { name, mbid } : { name });
	}
	if (cleaned.length === 0) return { list: null, json: null };
	return { list: cleaned, json: JSON.stringify(cleaned) };
}

function buildNormalizedScrobbleInput(
	input: ScrobbleInput,
	nowMs: number,
	evaluated?: EditRuleEvaluationResult,
	matchedRuleIds?: string[]
): NormalizedScrobbleInput {
	let trackName = input.trackName.trim().slice(0, 300);
	let artistName = input.artistName.trim().slice(0, 300);
	let albumName = (input.albumName ?? '').trim().slice(0, 300);
	let albumArtist = input.albumArtist?.trim().slice(0, 300) || '';

	if (evaluated?.matched) {
		artistName = evaluated.after.artist;
		trackName = evaluated.after.track;
		albumName = evaluated.after.album;
		albumArtist = evaluated.after.album_artist;
		if (matchedRuleIds) {
			matchedRuleIds.push(...evaluated.appliedRuleIds);
		}
	}

	let listenedAt = input.listenedAt ?? new Date(nowMs);
	if (listenedAt.getTime() > nowMs + 10 * 60 * 1000) {
		listenedAt = new Date(nowMs);
	}
	const visibility: ScrobbleVisibility = input.visibility ?? 'public';
	const normalizedArtistKey = normalizeKeyPart(artistName);
	const normalizedTrackKey = normalizeTrackKey(artistName, trackName);
	const cleanReleaseMbid = input.releaseMbid ? normalizeMbid(input.releaseMbid) : null;
	const cleanRecordingMbid = input.recordingMbid ? normalizeMbid(input.recordingMbid) : null;
	const cleanTrackMbId = input.trackMbId ? normalizeMbid(input.trackMbId) : null;
	const { list: artistMbids, json: artistMbidsJson } = sanitizeArtistMbids(input.artistMbids);
	const cleanIsrc = input.isrc ? normalizeIsrc(input.isrc) : null;
	const cleanOriginUrl = sanitizeOptionalOriginUrl(input.originUrl);
	const cleanMediaPlayer = input.mediaPlayer?.trim().slice(0, 120) || null;

	// Scale dedup window down for tracks shorter than 2 minutes so legitimate back-to-back repeats are preserved
	const dedupWindowMs =
		typeof input.durationMs === 'number' &&
		Number.isFinite(input.durationMs) &&
		input.durationMs > 0 &&
		input.durationMs < DEDUP_WINDOW_MS
			? Math.max(5_000, Math.floor(input.durationMs * 0.8))
			: DEDUP_WINDOW_MS;

	const windowStart = new Date(listenedAt.getTime() - dedupWindowMs);
	const windowEnd = new Date(listenedAt.getTime() + dedupWindowMs);

	return {
		trackName,
		artistName,
		albumName,
		albumArtist: albumArtist || null,
		listenedAt,
		visibility,
		normalizedArtistKey,
		normalizedTrackKey,
		cleanReleaseMbid,
		cleanRecordingMbid,
		cleanTrackMbId,
		artistMbidsJson,
		artistMbids,
		cleanIsrc,
		cleanOriginUrl,
		cleanMediaPlayer,
		durationMs: input.durationMs ?? null,
		source: input.source ?? 'listenbrainz',
		apActivityUri: input.apActivityUri ?? null,
		atprotoUri: input.atprotoUri ?? null,
		atprotoAlphaUri: input.atprotoAlphaUri ?? null,
		windowStart,
		windowEnd
	};
}

async function normalizeScrobbleInput(
	input: ScrobbleInput,
	nowMs: number,
	rules?: EditRuleDto[],
	matchedRuleIds?: string[]
): Promise<NormalizedScrobbleInput> {
	let evaluated: EditRuleEvaluationResult | undefined;
	if (rules && rules.length > 0 && !input.skipEditRules) {
		evaluated = await evaluateEditRulesOnSample(rules, {
			artist: input.artistName.trim().slice(0, 300),
			track: input.trackName.trim().slice(0, 300),
			album: (input.albumName ?? '').trim().slice(0, 300),
			album_artist: input.albumArtist?.trim().slice(0, 300) || ''
		});
	}
	return buildNormalizedScrobbleInput(input, nowMs, evaluated, matchedRuleIds);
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
			.select({ id: scrobbles.id, atprotoAlphaUri: scrobbles.atprotoAlphaUri })
			.from(scrobbles)
			.where(
				or(
					eq(scrobbles.atprotoUri, sql.placeholder('atprotoUri')),
					eq(scrobbles.atprotoAlphaUri, sql.placeholder('atprotoUri'))
				)
			)
			.limit(1)
			.prepare(),
		selectKnownDuration: db
			.select({ durationMs: scrobbles.durationMs })
			.from(scrobbles)
			.where(
				and(
					eq(scrobbles.actorId, sql.placeholder('actorId')),
					eq(scrobbles.normalizedTrackKey, sql.placeholder('normalizedTrackKey')),
					isNotNull(scrobbles.durationMs)
				)
			)
			.orderBy(desc(scrobbles.listenedAt))
			.limit(1)
			.prepare(),
		selectDedup: db
			.select({
				id: scrobbles.id,
				atprotoUri: scrobbles.atprotoUri,
				atprotoAlphaUri: scrobbles.atprotoAlphaUri
			})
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
				albumArtist: sql.placeholder('albumArtist'),
				normalizedArtistKey: sql.placeholder('normalizedArtistKey'),
				normalizedTrackKey: sql.placeholder('normalizedTrackKey'),
				recordingMbid: sql.placeholder('recordingMbid'),
				trackMbId: sql.placeholder('trackMbId'),
				artistMbidsJson: sql.placeholder('artistMbidsJson'),
				isrc: sql.placeholder('isrc'),
				originUrl: sql.placeholder('originUrl'),
				mediaPlayer: sql.placeholder('mediaPlayer'),
				durationMs: sql.placeholder('durationMs'),
				visibility: sql.placeholder('visibility'),
				source: sql.placeholder('source'),
				listenedAt: sql.placeholder('listenedAt'),
				apActivityUri: sql.placeholder('apActivityUri'),
				atprotoUri: sql.placeholder('atprotoUri'),
				atprotoAlphaUri: sql.placeholder('atprotoAlphaUri')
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

	if (normalized.atprotoAlphaUri) {
		const existingByAlphaUri = stmts.selectByAtprotoUri.get({
			atprotoUri: normalized.atprotoAlphaUri
		});
		if (existingByAlphaUri) {
			return {
				status: 'duplicate',
				scrobbleId: existingByAlphaUri.id,
				apActivityUri: normalized.apActivityUri
			};
		}
	}

	let windowStartMs = normalized.windowStart.getTime();
	let windowEndMs = normalized.windowEnd.getTime();
	if (normalized.durationMs === null) {
		const knownDur = stmts.selectKnownDuration.get({
			actorId,
			normalizedTrackKey: normalized.normalizedTrackKey
		})?.durationMs;
		if (typeof knownDur === 'number' && knownDur > 0 && knownDur < DEDUP_WINDOW_MS) {
			const narrowed = Math.max(5_000, Math.floor(knownDur * 0.8));
			windowStartMs = normalized.listenedAt.getTime() - narrowed;
			windowEndMs = normalized.listenedAt.getTime() + narrowed;
		}
	}

	const duplicate = stmts.selectDedup.get({
		actorId,
		normalizedTrackKey: normalized.normalizedTrackKey,
		windowStart: windowStartMs,
		windowEnd: windowEndMs
	});

	if (duplicate) {
		if (normalized.atprotoAlphaUri && !duplicate.atprotoAlphaUri) {
			tx.update(scrobbles)
				.set({ atprotoAlphaUri: normalized.atprotoAlphaUri })
				.where(eq(scrobbles.id, duplicate.id))
				.run();
		} else if (normalized.atprotoUri && !duplicate.atprotoUri) {
			tx.update(scrobbles)
				.set({ atprotoUri: normalized.atprotoUri })
				.where(eq(scrobbles.id, duplicate.id))
				.run();
		}
		return { status: 'duplicate', scrobbleId: duplicate.id };
	}

	let releaseId: string | null = null;
	let releaseCoverUrl: string | null = null;
	let pendingArtworkLookup: { id: string; force: boolean } | undefined;
	if (normalized.albumName) {
		const release = upsertReleaseSync(
			tx,
			normalized.albumArtist?.trim() || normalized.artistName,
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
		albumArtist: normalized.albumArtist,
		normalizedArtistKey: normalized.normalizedArtistKey,
		normalizedTrackKey: normalized.normalizedTrackKey,
		recordingMbid: normalized.cleanRecordingMbid,
		trackMbId: normalized.cleanTrackMbId,
		artistMbidsJson: normalized.artistMbidsJson,
		isrc: normalized.cleanIsrc,
		originUrl: normalized.cleanOriginUrl,
		mediaPlayer: normalized.cleanMediaPlayer,
		durationMs: normalized.durationMs,
		visibility: normalized.visibility,
		source: normalized.source,
		listenedAt: normalized.listenedAt,
		apActivityUri: normalized.apActivityUri,
		atprotoUri: normalized.atprotoUri,
		atprotoAlphaUri: normalized.atprotoAlphaUri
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
		| 'trackName'
		| 'artistName'
		| 'albumName'
		| 'albumArtist'
		| 'durationMs'
		| 'releaseMbid'
		| 'visibility'
		| 'skipEditRules'
	>
) {
	let trackName = input.trackName.trim().slice(0, 300);
	let artistName = input.artistName.trim().slice(0, 300);
	let albumName = (input.albumName ?? '').trim().slice(0, 300);
	let albumArtist = input.albumArtist?.trim().slice(0, 300) || '';
	if (!input.skipEditRules) {
		const rules = getEnabledEditRulesForActor(actorId);
		if (rules.length > 0) {
			const evaluated = await evaluateEditRulesOnSample(rules, {
				artist: artistName,
				track: trackName,
				album: albumName,
				album_artist: albumArtist
			});
			if (evaluated.matched) {
				artistName = evaluated.after.artist;
				trackName = evaluated.after.track;
				albumName = evaluated.after.album;
				albumArtist = evaluated.after.album_artist;
			}
		}
	}
	const visibility: ScrobbleVisibility = input.visibility ?? 'public';

	let releaseId: string | null = null;
	let coverUrl: string | null = null;
	if (albumName) {
		const release = upsertReleaseSync(db, albumArtist || artistName, albumName, input.releaseMbid);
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
	const rules = input.skipEditRules ? [] : getEnabledEditRulesForActor(actorId);
	const matchedRuleIds: string[] = [];
	const normalized = await normalizeScrobbleInput(input, Date.now(), rules, matchedRuleIds);
	const {
		trackName,
		artistName,
		albumName,
		albumArtist,
		listenedAt,
		visibility,
		cleanReleaseMbid,
		cleanRecordingMbid,
		cleanTrackMbId,
		artistMbids,
		cleanIsrc,
		cleanOriginUrl,
		cleanMediaPlayer
	} = normalized;

	const txResult = db.transaction((tx) => insertScrobbleInTx(tx, actorId, normalized), {
		behavior: 'immediate'
	});

	if (matchedRuleIds.length > 0 && txResult.status === 'recorded') {
		recordMatchedEditRules(matchedRuleIds);
	}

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
			albumArtist,
			durationMs: input.durationMs ?? null,
			releaseMbid: cleanReleaseMbid,
			recordingMbid: cleanRecordingMbid,
			trackMbId: cleanTrackMbId,
			artistMbids,
			isrc: cleanIsrc,
			originUrl: cleanOriginUrl,
			mediaPlayer: cleanMediaPlayer,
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
			albumArtist,
			durationMs: input.durationMs ?? null,
			releaseMbid: cleanReleaseMbid,
			recordingMbid: cleanRecordingMbid,
			trackMbId: cleanTrackMbId,
			artistMbids,
			isrc: cleanIsrc,
			originUrl: cleanOriginUrl,
			mediaPlayer: cleanMediaPlayer,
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
	albumArtist?: string | null;
	recordingMbid?: string | null;
	releaseMbid?: string | null;
	trackMbId?: string | null;
	artistMbids?: ArtistMbidCredit[] | null;
	isrc?: string | null;
	originUrl?: string | null;
}

export type UpdateScrobbleMetadataResult =
	| {
			status: 'updated';
			scrobble: {
				id: string;
				trackName: string;
				artistName: string;
				albumName: string;
				albumArtist: string | null;
				normalizedArtistKey: string;
				normalizedTrackKey: string;
				releaseId: string | null;
				recordingMbid: string | null;
				releaseMbid: string | null;
				trackMbId: string | null;
				artistMbids: ArtistMbidCredit[];
				isrc: string | null;
				originUrl: string | null;
			};
	  }
	| { status: 'not_found' }
	| { status: 'forbidden' }
	| { status: 'invalid'; error: string };

export const MAX_SCROBBLE_FIELD_LENGTH = 300;

function validateOptionalEditMetadata(input: {
	albumArtist?: string | null;
	recordingMbid?: string | null;
	releaseMbid?: string | null;
	trackMbId?: string | null;
	artistMbids?: ArtistMbidCredit[] | null;
	isrc?: string | null;
	originUrl?: string | null;
}):
	| {
			ok: true;
			albumArtist: string | null | undefined;
			recordingMbid: string | null | undefined;
			releaseMbid: string | null | undefined;
			trackMbId: string | null | undefined;
			artistMbids: ArtistMbidCredit[] | null | undefined;
			artistMbidsJson: string | null | undefined;
			isrc: string | null | undefined;
			originUrl: string | null | undefined;
	  }
	| { ok: false; error: string } {
	let albumArtist: string | null | undefined = undefined;
	if (input.albumArtist !== undefined) {
		const trimmed = (input.albumArtist ?? '').trim();
		if (trimmed.length > MAX_SCROBBLE_FIELD_LENGTH) {
			return {
				ok: false,
				error: `Album artist must be ${MAX_SCROBBLE_FIELD_LENGTH} characters or fewer.`
			};
		}
		albumArtist = trimmed || null;
	}

	const checkMbid = (raw: string | null | undefined, label: string): string | null | undefined => {
		if (raw === undefined) return undefined;
		if (raw === null || !raw.trim()) return null;
		const clean = normalizeMbid(raw);
		if (!clean) throw new Error(`${label} must be a valid MusicBrainz UUID.`);
		return clean;
	};

	let recordingMbid: string | null | undefined;
	let releaseMbid: string | null | undefined;
	let trackMbId: string | null | undefined;
	try {
		recordingMbid = checkMbid(input.recordingMbid, 'recording_mbid');
		releaseMbid = checkMbid(input.releaseMbid, 'release_mbid');
		trackMbId = checkMbid(input.trackMbId, 'track_mbid');
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : 'Invalid MBID.' };
	}

	let artistMbids: ArtistMbidCredit[] | null | undefined = undefined;
	let artistMbidsJson: string | null | undefined = undefined;
	if (input.artistMbids !== undefined) {
		if (input.artistMbids === null || input.artistMbids.length === 0) {
			artistMbids = null;
			artistMbidsJson = null;
		} else {
			const cleaned = sanitizeArtistMbids(input.artistMbids);
			artistMbids = cleaned.list;
			artistMbidsJson = cleaned.json;
		}
	}

	let isrc: string | null | undefined = undefined;
	if (input.isrc !== undefined) {
		if (input.isrc === null || !input.isrc.trim()) {
			isrc = null;
		} else {
			const cleanIsrc = normalizeIsrc(input.isrc);
			if (!cleanIsrc) {
				return { ok: false, error: 'ISRC must be a valid 12-character code.' };
			}
			isrc = cleanIsrc;
		}
	}

	let originUrl: string | null | undefined = undefined;
	if (input.originUrl !== undefined) {
		if (input.originUrl === null || !input.originUrl.trim()) {
			originUrl = null;
		} else {
			try {
				const parsed = assertPublicHttpUrl(input.originUrl.trim(), 'origin URL');
				if (parsed.protocol !== 'https:') {
					return { ok: false, error: 'origin_url must use https://' };
				}
				originUrl = parsed.href;
			} catch (err) {
				return { ok: false, error: err instanceof Error ? err.message : 'Invalid origin_url.' };
			}
		}
	}

	return {
		ok: true,
		albumArtist,
		recordingMbid,
		releaseMbid,
		trackMbId,
		artistMbids,
		artistMbidsJson,
		isrc,
		originUrl
	};
}

export function parseStoredArtistMbids(rawJson: string | null | undefined): ArtistMbidCredit[] {
	if (!rawJson) return [];
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		if (!Array.isArray(parsed)) return [];
		return sanitizeArtistMbids(parsed as ArtistMbidCredit[]).list ?? [];
	} catch {
		return [];
	}
}

export function dispatchEditSyncHooks(payload: FederatedScrobblePayload) {
	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION === '1') return;
	if (editFederationHook && payload.apActivityUri) {
		const fedHook = editFederationHook;
		void Promise.resolve()
			.then(() => fedHook(payload))
			.catch(() => {});
	}
	if (editMirrorHook && (payload.atprotoUri || payload.atprotoAlphaUri)) {
		const mirHook = editMirrorHook;
		void Promise.resolve()
			.then(() => mirHook(payload))
			.catch(() => {});
	}
}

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

	const extra = validateOptionalEditMetadata(input);
	if (!extra.ok) {
		return { status: 'invalid', error: extra.error };
	}

	const normalizedArtistKey = normalizeKeyPart(artistName);
	const normalizedTrackKey = normalizeTrackKey(artistName, trackName);
	const now = new Date();

	let pendingArtworkLookup: { id: string; force: boolean } | undefined;
	let syncPayload: FederatedScrobblePayload | null = null;

	const txResult = db.transaction(
		(tx): UpdateScrobbleMetadataResult => {
			const existing = tx
				.select()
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

			const nextAlbumArtist =
				extra.albumArtist !== undefined ? extra.albumArtist : (existing.albumArtist ?? null);
			const releaseArtist = nextAlbumArtist?.trim() || artistName;

			let releaseId: string | null = null;
			let effectiveReleaseMbid: string | null = extra.releaseMbid ?? null;
			if (albumName) {
				const release = upsertReleaseSync(tx, releaseArtist, albumName, extra.releaseMbid);
				releaseId = release.id;
				if (extra.releaseMbid !== undefined) {
					tx.update(releases)
						.set({ mbid: extra.releaseMbid })
						.where(eq(releases.id, releaseId))
						.run();
				} else {
					const relRow = tx
						.select({ mbid: releases.mbid })
						.from(releases)
						.where(eq(releases.id, releaseId))
						.limit(1)
						.get();
					effectiveReleaseMbid = relRow?.mbid ?? null;
					// Preserve prior release MBID when albumArtist changed on the same album and no MBID was supplied
					if (
						!effectiveReleaseMbid &&
						existing.releaseId &&
						existing.releaseId !== releaseId &&
						normalizeKeyPart(existing.albumName) === normalizeKeyPart(albumName)
					) {
						const oldRel = tx
							.select({ mbid: releases.mbid })
							.from(releases)
							.where(eq(releases.id, existing.releaseId))
							.limit(1)
							.get();
						if (oldRel?.mbid) {
							effectiveReleaseMbid = oldRel.mbid;
							tx.update(releases)
								.set({ mbid: oldRel.mbid })
								.where(eq(releases.id, releaseId))
								.run();
						}
					}
				}
				if (release.shouldResolveArtwork) {
					pendingArtworkLookup = { id: release.id, force: release.forceArtwork };
				}
			}

			const nextRecordingMbid =
				extra.recordingMbid !== undefined ? extra.recordingMbid : (existing.recordingMbid ?? null);
			const nextTrackMbId =
				extra.trackMbId !== undefined ? extra.trackMbId : (existing.trackMbId ?? null);
			const nextArtistMbidsJson =
				extra.artistMbidsJson !== undefined
					? extra.artistMbidsJson
					: (existing.artistMbidsJson ?? null);
			const nextIsrc = extra.isrc !== undefined ? extra.isrc : (existing.isrc ?? null);
			const nextOriginUrl =
				extra.originUrl !== undefined ? extra.originUrl : (existing.originUrl ?? null);

			tx.update(scrobbles)
				.set({
					trackName,
					artistName,
					albumName,
					albumArtist: nextAlbumArtist,
					normalizedArtistKey,
					normalizedTrackKey,
					releaseId,
					recordingMbid: nextRecordingMbid,
					trackMbId: nextTrackMbId,
					artistMbidsJson: nextArtistMbidsJson,
					isrc: nextIsrc,
					originUrl: nextOriginUrl,
					updatedAt: now
				})
				.where(and(eq(scrobbles.id, scrobbleId), eq(scrobbles.actorId, actorId)))
				.run();

			const oldAlbumArtist = existing.albumArtist?.trim() || existing.artistName;
			migrateActorEntityReferencesInTx(tx, actorId, [
				{
					oldArtistKey: existing.normalizedArtistKey || normalizeKeyPart(existing.artistName),
					oldTrackKey: existing.normalizedTrackKey,
					oldAlbumKey: existing.albumName
						? normalizeAlbumKey(oldAlbumArtist, existing.albumName)
						: null,
					oldReleaseId: existing.releaseId ?? null,
					newArtistName: artistName,
					newTrackName: trackName,
					newAlbumName: albumName,
					newArtistKey: normalizedArtistKey,
					newTrackKey: normalizedTrackKey,
					newAlbumKey: albumName ? normalizeAlbumKey(releaseArtist, albumName) : null,
					newReleaseId: releaseId
				}
			]);

			const parsedArtistMbids = parseStoredArtistMbids(nextArtistMbidsJson);
			syncPayload = {
				scrobbleId: existing.id,
				actorId,
				trackName,
				artistName,
				albumName,
				albumArtist: nextAlbumArtist,
				durationMs: existing.durationMs ?? null,
				releaseMbid: effectiveReleaseMbid,
				recordingMbid: nextRecordingMbid,
				trackMbId: nextTrackMbId,
				artistMbids: parsedArtistMbids,
				isrc: nextIsrc,
				originUrl: nextOriginUrl,
				mediaPlayer: existing.mediaPlayer ?? null,
				visibility: (existing.visibility as ScrobbleVisibility) || 'public',
				listenedAt: existing.listenedAt,
				apActivityUri: existing.apActivityUri,
				atprotoUri: existing.atprotoUri,
				atprotoAlphaUri: existing.atprotoAlphaUri
			};

			return {
				status: 'updated',
				scrobble: {
					id: existing.id,
					trackName,
					artistName,
					albumName,
					albumArtist: nextAlbumArtist,
					normalizedArtistKey,
					normalizedTrackKey,
					releaseId,
					recordingMbid: nextRecordingMbid,
					releaseMbid: effectiveReleaseMbid,
					trackMbId: nextTrackMbId,
					artistMbids: parsedArtistMbids,
					isrc: nextIsrc,
					originUrl: nextOriginUrl
				}
			};
		},
		{ behavior: 'immediate' }
	);

	if (pendingArtworkLookup) {
		void resolveReleaseArtwork(pendingArtworkLookup.id, { force: pendingArtworkLookup.force });
	}
	if (syncPayload) {
		dispatchEditSyncHooks(syncPayload);
	}

	return txResult;
}

export interface BulkEditScrobblesInput {
	match: {
		scrobbleIds?: string[];
		excludeScrobbleIds?: string[];
		artist?: string;
		track?: string;
		album?: string;
		matchEmptyAlbum?: boolean;
	};
	update: {
		artist?: string;
		track?: string;
		album?: string | null;
		albumArtist?: string | null;
		recordingMbid?: string | null;
		releaseMbid?: string | null;
		trackMbId?: string | null;
		artistMbids?: ArtistMbidCredit[] | null;
		isrc?: string | null;
		originUrl?: string | null;
	};
	rememberRule?: boolean;
}

export type BulkEditScrobblesResult =
	{ status: 'ok'; updated: number; ruleId: string | null } | { status: 'invalid'; error: string };

export function bulkEditScrobbles(
	actorId: string,
	input: BulkEditScrobblesInput
): BulkEditScrobblesResult {
	const rawIds = Array.isArray(input.match.scrobbleIds)
		? [...new Set(input.match.scrobbleIds.map((id) => id.trim()).filter(Boolean))]
		: [];
	const excludeIds = Array.isArray(input.match.excludeScrobbleIds)
		? [...new Set(input.match.excludeScrobbleIds.map((id) => id.trim()).filter(Boolean))]
		: [];
	const matchArtist = (input.match.artist ?? '').trim();
	const matchTrack = (input.match.track ?? '').trim();
	const matchAlbum = (input.match.album ?? '').trim();

	if (rawIds.length === 0 && !matchArtist) {
		return {
			status: 'invalid',
			error: 'Provide scrobble_ids or match.artist for bulk editing.'
		};
	}
	if (rawIds.length > 500) {
		return { status: 'invalid', error: 'At most 500 scrobble_ids can be specified per request.' };
	}

	const nextArtistOpt = input.update.artist !== undefined ? input.update.artist.trim() : undefined;
	const nextTrackOpt = input.update.track !== undefined ? input.update.track.trim() : undefined;
	const nextAlbumOpt =
		input.update.album !== undefined ? (input.update.album ?? '').trim() : undefined;

	if (
		nextArtistOpt !== undefined &&
		(!nextArtistOpt || nextArtistOpt.length > MAX_SCROBBLE_FIELD_LENGTH)
	) {
		return {
			status: 'invalid',
			error: `Artist name must be 1 to ${MAX_SCROBBLE_FIELD_LENGTH} characters.`
		};
	}
	if (
		nextTrackOpt !== undefined &&
		(!nextTrackOpt || nextTrackOpt.length > MAX_SCROBBLE_FIELD_LENGTH)
	) {
		return {
			status: 'invalid',
			error: `Track name must be 1 to ${MAX_SCROBBLE_FIELD_LENGTH} characters.`
		};
	}
	if (nextAlbumOpt !== undefined && nextAlbumOpt.length > MAX_SCROBBLE_FIELD_LENGTH) {
		return {
			status: 'invalid',
			error: `Album name must be ${MAX_SCROBBLE_FIELD_LENGTH} characters or fewer.`
		};
	}

	const extra = validateOptionalEditMetadata(input.update);
	if (!extra.ok) {
		return { status: 'invalid', error: extra.error };
	}

	if (
		nextArtistOpt === undefined &&
		nextTrackOpt === undefined &&
		nextAlbumOpt === undefined &&
		extra.albumArtist === undefined &&
		extra.recordingMbid === undefined &&
		extra.releaseMbid === undefined &&
		extra.trackMbId === undefined &&
		extra.artistMbids === undefined &&
		extra.isrc === undefined &&
		extra.originUrl === undefined
	) {
		return { status: 'invalid', error: 'At least one update field is required.' };
	}

	const conditions = [eq(scrobbles.actorId, actorId)];
	if (rawIds.length > 0) {
		conditions.push(inArray(scrobbles.id, rawIds));
	}
	if (excludeIds.length > 0) {
		conditions.push(notInArray(scrobbles.id, excludeIds));
	}
	if (matchArtist) {
		const normA = normalizeKeyPart(matchArtist);
		if (normA) conditions.push(eq(scrobbles.normalizedArtistKey, normA));
		else conditions.push(sql`lower(${scrobbles.artistName}) = ${matchArtist.toLowerCase()}`);
	}
	if (matchTrack) {
		if (matchArtist) {
			conditions.push(eq(scrobbles.normalizedTrackKey, normalizeTrackKey(matchArtist, matchTrack)));
		} else {
			conditions.push(sql`lower(${scrobbles.trackName}) = ${matchTrack.toLowerCase()}`);
		}
	}
	if (matchAlbum) {
		conditions.push(sql`lower(${scrobbles.albumName}) = ${matchAlbum.toLowerCase()}`);
	} else if (input.match.matchEmptyAlbum) {
		conditions.push(eq(scrobbles.albumName, ''));
	}

	const syncPayloads: FederatedScrobblePayload[] = [];
	const pendingArtwork = new Map<string, boolean>();
	const now = new Date();
	const matchedSample: {
		value: { artistName: string; trackName: string; albumName: string } | null;
	} = {
		value: null
	};

	const updatedCount = db.transaction(
		(tx) => {
			const rows = tx
				.select()
				.from(scrobbles)
				.where(and(...conditions))
				.orderBy(desc(scrobbles.listenedAt))
				.limit(2000)
				.all();

			if (rows.length === 0) return 0;
			matchedSample.value = {
				artistName: rows[0].artistName,
				trackName: rows[0].trackName,
				albumName: rows[0].albumName
			};

			const releaseCache = new Map<string, CachedRelease>();
			const entityChanges: EntityReferenceChange[] = [];
			let count = 0;

			for (const row of rows) {
				const artistName = nextArtistOpt ?? row.artistName;
				const trackName = nextTrackOpt ?? row.trackName;
				const albumName = nextAlbumOpt !== undefined ? nextAlbumOpt : row.albumName;
				const albumArtist =
					extra.albumArtist !== undefined ? extra.albumArtist : (row.albumArtist ?? null);
				const releaseArtist = albumArtist?.trim() || artistName;
				const normalizedArtistKey = normalizeKeyPart(artistName);
				const normalizedTrackKey = normalizeTrackKey(artistName, trackName);

				let releaseId: string | null = null;
				const effectiveReleaseMbid: string | null = extra.releaseMbid ?? null;
				if (albumName) {
					const release = upsertReleaseSync(
						tx,
						releaseArtist,
						albumName,
						extra.releaseMbid,
						releaseCache
					);
					releaseId = release.id;
					if (extra.releaseMbid !== undefined) {
						tx.update(releases)
							.set({ mbid: extra.releaseMbid })
							.where(eq(releases.id, releaseId))
							.run();
					}
					if (release.shouldResolveArtwork) {
						pendingArtwork.set(
							release.id,
							(pendingArtwork.get(release.id) ?? false) || release.forceArtwork
						);
					}
				}

				const recordingMbid =
					extra.recordingMbid !== undefined ? extra.recordingMbid : (row.recordingMbid ?? null);
				const trackMbId = extra.trackMbId !== undefined ? extra.trackMbId : (row.trackMbId ?? null);
				const artistMbidsJson =
					extra.artistMbidsJson !== undefined
						? extra.artistMbidsJson
						: (row.artistMbidsJson ?? null);
				const isrc = extra.isrc !== undefined ? extra.isrc : (row.isrc ?? null);
				const originUrl = extra.originUrl !== undefined ? extra.originUrl : (row.originUrl ?? null);

				const res = tx
					.update(scrobbles)
					.set({
						artistName,
						trackName,
						albumName,
						albumArtist,
						normalizedArtistKey,
						normalizedTrackKey,
						releaseId,
						recordingMbid,
						trackMbId,
						artistMbidsJson,
						isrc,
						originUrl,
						updatedAt: now
					})
					.where(and(eq(scrobbles.id, row.id), eq(scrobbles.actorId, actorId)))
					.run();
				count += res.changes;

				const oldAlbumArtist = row.albumArtist?.trim() || row.artistName;
				entityChanges.push({
					oldArtistKey: row.normalizedArtistKey || normalizeKeyPart(row.artistName),
					oldTrackKey: row.normalizedTrackKey,
					oldAlbumKey: row.albumName ? normalizeAlbumKey(oldAlbumArtist, row.albumName) : null,
					oldReleaseId: row.releaseId ?? null,
					newArtistName: artistName,
					newTrackName: trackName,
					newAlbumName: albumName,
					newArtistKey: normalizedArtistKey,
					newTrackKey: normalizedTrackKey,
					newAlbumKey: albumName ? normalizeAlbumKey(releaseArtist, albumName) : null,
					newReleaseId: releaseId
				});

				if (
					syncPayloads.length < 50 &&
					(row.apActivityUri || row.atprotoUri || row.atprotoAlphaUri)
				) {
					syncPayloads.push({
						scrobbleId: row.id,
						actorId,
						trackName,
						artistName,
						albumName,
						albumArtist,
						durationMs: row.durationMs ?? null,
						releaseMbid: effectiveReleaseMbid,
						recordingMbid,
						trackMbId,
						artistMbids: parseStoredArtistMbids(artistMbidsJson),
						isrc,
						originUrl,
						mediaPlayer: row.mediaPlayer ?? null,
						visibility: (row.visibility as ScrobbleVisibility) || 'public',
						listenedAt: row.listenedAt,
						apActivityUri: row.apActivityUri,
						atprotoUri: row.atprotoUri,
						atprotoAlphaUri: row.atprotoAlphaUri
					});
				}
			}

			if (entityChanges.length > 0) {
				migrateActorEntityReferencesInTx(tx, actorId, entityChanges);
			}

			return count;
		},
		{ behavior: 'immediate' }
	);

	for (const [relId, force] of pendingArtwork) {
		void resolveReleaseArtwork(relId, { force });
	}
	for (const payload of syncPayloads) {
		dispatchEditSyncHooks(payload);
	}

	let ruleId: string | null = null;
	if (input.rememberRule && (matchTrack || rawIds.length === 1)) {
		const ruleMatchArtist = matchArtist || matchedSample.value?.artistName || '';
		const ruleMatchTrack = matchTrack || matchedSample.value?.trackName || '';
		if (ruleMatchArtist && ruleMatchTrack) {
			const rule = upsertRememberedExactRule({
				actorId,
				matchArtist: ruleMatchArtist,
				matchTrack: ruleMatchTrack,
				matchAlbum: matchAlbum || null,
				replaceArtist: nextArtistOpt ?? null,
				replaceTrack: nextTrackOpt ?? null,
				replaceAlbum: nextAlbumOpt ?? null,
				replaceAlbumArtist: extra.albumArtist ?? null
			});
			ruleId = rule.id;
		}
	}

	return { status: 'ok', updated: updatedCount, ruleId };
}

export function bulkDeleteScrobbles(
	actorId: string,
	rawIds: string[]
): { status: 'ok'; deleted: number } | { status: 'invalid'; error: string } {
	const ids = [...new Set(rawIds.map((id) => id.trim()).filter(Boolean))];
	if (ids.length === 0) {
		return { status: 'invalid', error: 'Provide at least one scrobble ID to delete.' };
	}
	if (ids.length > 200) {
		return { status: 'invalid', error: 'At most 200 scrobbles can be deleted in one batch.' };
	}

	const deletedRows = db.transaction(
		(tx) =>
			tx
				.delete(scrobbles)
				.where(and(eq(scrobbles.actorId, actorId), inArray(scrobbles.id, ids)))
				.returning({
					id: scrobbles.id,
					apActivityUri: scrobbles.apActivityUri,
					atprotoUri: scrobbles.atprotoUri,
					atprotoAlphaUri: scrobbles.atprotoAlphaUri,
					visibility: scrobbles.visibility
				})
				.all(),
		{ behavior: 'immediate' }
	);

	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
		for (const row of deletedRows) {
			if (deleteFederationHook && row.apActivityUri) {
				const fedDel = deleteFederationHook;
				void Promise.resolve()
					.then(() =>
						fedDel({
							actorId,
							apActivityUri: row.apActivityUri,
							visibility: row.visibility
						})
					)
					.catch(() => {});
			}
			if (deleteMirrorHook && (row.atprotoUri || row.atprotoAlphaUri)) {
				const mirDel = deleteMirrorHook;
				void Promise.resolve()
					.then(() =>
						mirDel({
							actorId,
							atprotoUri: row.atprotoUri,
							atprotoAlphaUri: row.atprotoAlphaUri,
							visibility: row.visibility
						})
					)
					.catch(() => {});
			}
		}
	}

	return { status: 'ok', deleted: deletedRows.length };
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

	const rules = options?.skipEditRules ? [] : getEnabledEditRulesForActor(actorId);
	const matchedRuleIds: string[] = [];

	for (let chunkStart = 0; chunkStart < inputs.length; chunkStart += chunkSize) {
		const chunkEnd = Math.min(chunkStart + chunkSize, inputs.length);
		const pendingArtworkLookups = new Map<string, boolean>();
		const chunkFederations: FederatedScrobblePayload[] = [];
		const chunkMirrors: Array<FederatedScrobblePayload & { source: string }> = [];
		const chunkStreamPublishes: typeof pendingStreamPublishes = [];

		const nowMs = Date.now();
		const chunkEvaluations = new Map<number, EditRuleEvaluationResult>();
		if (rules.length > 0) {
			const eligibleRowIndices: number[] = [];
			const eligibleSamples: RuleSampleFields[] = [];
			for (let rowIndex = chunkStart; rowIndex < chunkEnd; rowIndex += 1) {
				const input = inputs[rowIndex];
				if (!input.skipEditRules) {
					eligibleRowIndices.push(rowIndex);
					eligibleSamples.push({
						artist: input.artistName.trim().slice(0, 300),
						track: input.trackName.trim().slice(0, 300),
						album: (input.albumName ?? '').trim().slice(0, 300),
						album_artist: input.albumArtist?.trim().slice(0, 300) || ''
					});
				}
			}
			if (eligibleSamples.length > 0) {
				const batchEvaluated = await evaluateEditRulesBatch(rules, eligibleSamples);
				for (let i = 0; i < eligibleRowIndices.length; i += 1) {
					chunkEvaluations.set(eligibleRowIndices[i], batchEvaluated[i]);
				}
			}
		}

		const chunkNormalized: Array<{
			rowIndex: number;
			input: ScrobbleInput;
			normalized: NormalizedScrobbleInput;
			rowMatchedIds: string[];
		}> = [];
		for (let rowIndex = chunkStart; rowIndex < chunkEnd; rowIndex += 1) {
			const input = inputs[rowIndex];
			const rowMatchedIds: string[] = [];
			const normalized = buildNormalizedScrobbleInput(
				input,
				nowMs,
				chunkEvaluations.get(rowIndex),
				rowMatchedIds
			);
			chunkNormalized.push({ rowIndex, input, normalized, rowMatchedIds });
		}

		const chunkResults = db.transaction(
			(tx) => {
				const releaseCache = new Map<string, CachedRelease>();
				const perRowResults: ScrobbleResult[] = [];

				for (const { rowIndex, input, normalized, rowMatchedIds } of chunkNormalized) {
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
						if (rowMatchedIds.length > 0) {
							matchedRuleIds.push(...rowMatchedIds);
						}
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
								albumArtist: normalized.albumArtist,
								durationMs: normalized.durationMs,
								releaseMbid: normalized.cleanReleaseMbid,
								recordingMbid: normalized.cleanRecordingMbid,
								trackMbId: normalized.cleanTrackMbId,
								artistMbids: normalized.artistMbids,
								isrc: normalized.cleanIsrc,
								originUrl: normalized.cleanOriginUrl,
								mediaPlayer: normalized.cleanMediaPlayer,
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

	if (matchedRuleIds.length > 0) {
		recordMatchedEditRules(matchedRuleIds);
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
				albumArtist: scrobbles.albumArtist,
				normalizedTrackKey: scrobbles.normalizedTrackKey,
				recordingMbid: scrobbles.recordingMbid,
				trackMbId: scrobbles.trackMbId,
				artistMbidsJson: scrobbles.artistMbidsJson,
				isrc: scrobbles.isrc,
				originUrl: scrobbles.originUrl,
				visibility: scrobbles.visibility,
				source: scrobbles.source,
				listenedAt: scrobbles.listenedAt,
				releaseId: scrobbles.releaseId,
				releaseMbid: releases.mbid,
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
				.groupBy(scrobbles.normalizedArtistKey)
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
					artists: sql<number>`count(distinct ${scrobbles.normalizedArtistKey})`,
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
				.select({ total: sql<number>`count(distinct ${scrobbles.normalizedArtistKey})` })
				.from(scrobbles)
				.where(periodFilter)
				.then((r) => r[0]),
			db
				.select({ playCount: sql<number>`count(*)`.as('play_count') })
				.from(scrobbles)
				.where(periodFilter)
				.groupBy(scrobbles.normalizedArtistKey)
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
						.groupBy(scrobbles.normalizedArtistKey)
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

export interface EntityReferenceChange {
	oldArtistKey: string;
	oldTrackKey: string;
	oldAlbumKey: string | null;
	oldReleaseId: string | null;
	newArtistName: string;
	newTrackName: string;
	newAlbumName: string;
	newArtistKey: string;
	newTrackKey: string;
	newAlbumKey: string | null;
	newReleaseId: string | null;
}

export function migrateActorEntityReferencesInTx(
	tx: ScrobbleTx,
	actorId: string,
	changes: EntityReferenceChange[]
): void {
	if (changes.length === 0) return;

	const trackChanges = new Map<string, EntityReferenceChange>();
	const artistChanges = new Map<string, EntityReferenceChange>();
	const albumChanges = new Map<string, EntityReferenceChange>();

	for (const ch of changes) {
		if (ch.oldTrackKey && ch.oldTrackKey !== ch.newTrackKey) {
			trackChanges.set(ch.oldTrackKey, ch);
		}
		if (ch.oldArtistKey && ch.oldArtistKey !== ch.newArtistKey) {
			artistChanges.set(ch.oldArtistKey, ch);
		}
		if (
			ch.oldAlbumKey &&
			ch.newAlbumKey &&
			ch.oldAlbumKey !== ch.newAlbumKey &&
			ch.newAlbumName.trim()
		) {
			albumChanges.set(ch.oldAlbumKey, ch);
		}
	}

	const migrateTagRows = (
		entityType: 'artist' | 'album' | 'track',
		oldKey: string,
		newKey: string,
		newEntityArtistName: string,
		newEntityName: string
	) => {
		const rows = tx
			.select()
			.from(userTags)
			.where(
				and(
					eq(userTags.actorId, actorId),
					eq(userTags.entityType, entityType),
					eq(userTags.normalizedEntityKey, oldKey)
				)
			)
			.all();
		for (const row of rows) {
			const collision = tx
				.select({ id: userTags.id })
				.from(userTags)
				.where(
					and(
						eq(userTags.actorId, actorId),
						eq(userTags.entityType, entityType),
						eq(userTags.normalizedEntityKey, newKey),
						eq(userTags.normalizedTag, row.normalizedTag)
					)
				)
				.limit(1)
				.get();
			if (collision) {
				tx.delete(userTags).where(eq(userTags.id, row.id)).run();
			} else {
				tx.update(userTags)
					.set({
						normalizedEntityKey: newKey,
						entityArtistName: newEntityArtistName,
						entityName: newEntityName
					})
					.where(eq(userTags.id, row.id))
					.run();
			}
		}
	};

	for (const [oldTrackKey, ch] of trackChanges) {
		const remaining = tx
			.select({ c: sql<number>`count(*)` })
			.from(scrobbles)
			.where(and(eq(scrobbles.actorId, actorId), eq(scrobbles.normalizedTrackKey, oldTrackKey)))
			.get();
		if (Number(remaining?.c ?? 0) > 0) continue;

		tx.update(obsessions)
			.set({
				trackName: ch.newTrackName,
				artistName: ch.newArtistName,
				albumName: ch.newAlbumName,
				normalizedTrackKey: ch.newTrackKey,
				releaseId: ch.newReleaseId
			})
			.where(and(eq(obsessions.actorId, actorId), eq(obsessions.normalizedTrackKey, oldTrackKey)))
			.run();

		const oldFeedback = tx
			.select()
			.from(trackFeedback)
			.where(
				and(eq(trackFeedback.actorId, actorId), eq(trackFeedback.normalizedTrackKey, oldTrackKey))
			)
			.limit(1)
			.get();
		if (oldFeedback) {
			const targetFeedback = tx
				.select()
				.from(trackFeedback)
				.where(
					and(
						eq(trackFeedback.actorId, actorId),
						eq(trackFeedback.normalizedTrackKey, ch.newTrackKey)
					)
				)
				.limit(1)
				.get();
			if (targetFeedback) {
				if (oldFeedback.createdAt.getTime() > targetFeedback.createdAt.getTime()) {
					tx.update(trackFeedback)
						.set({
							score: oldFeedback.score,
							visibility: oldFeedback.visibility,
							createdAt: oldFeedback.createdAt
						})
						.where(eq(trackFeedback.id, targetFeedback.id))
						.run();
				}
				tx.delete(trackFeedback).where(eq(trackFeedback.id, oldFeedback.id)).run();
			} else {
				tx.update(trackFeedback)
					.set({
						normalizedTrackKey: ch.newTrackKey,
						trackName: ch.newTrackName,
						artistName: ch.newArtistName,
						albumName: ch.newAlbumName,
						releaseId: ch.newReleaseId
					})
					.where(eq(trackFeedback.id, oldFeedback.id))
					.run();
			}
		}

		migrateTagRows('track', oldTrackKey, ch.newTrackKey, ch.newArtistName, ch.newTrackName);
	}

	for (const [oldArtistKey, ch] of artistChanges) {
		const remaining = tx
			.select({ c: sql<number>`count(*)` })
			.from(scrobbles)
			.where(and(eq(scrobbles.actorId, actorId), eq(scrobbles.normalizedArtistKey, oldArtistKey)))
			.get();
		if (Number(remaining?.c ?? 0) > 0) continue;

		migrateTagRows('artist', oldArtistKey, ch.newArtistKey, ch.newArtistName, ch.newArtistName);
	}

	for (const [oldAlbumKey, ch] of albumChanges) {
		if (!ch.newAlbumKey) continue;
		const remaining = ch.oldReleaseId
			? tx
					.select({ c: sql<number>`count(*)` })
					.from(scrobbles)
					.where(and(eq(scrobbles.actorId, actorId), eq(scrobbles.releaseId, ch.oldReleaseId)))
					.get()
			: null;
		if (Number(remaining?.c ?? 0) > 0) continue;

		migrateTagRows('album', oldAlbumKey, ch.newAlbumKey, ch.newArtistName, ch.newAlbumName);
	}

	// Update actors.featuredItemJson if its entity matches a migrated change
	const actorRow = tx
		.select({ featuredItemJson: actors.featuredItemJson })
		.from(actors)
		.where(eq(actors.id, actorId))
		.limit(1)
		.get();
	if (actorRow?.featuredItemJson) {
		try {
			const parsed = JSON.parse(actorRow.featuredItemJson) as Record<string, unknown>;
			let dirty = false;
			const featArtist = typeof parsed.artist === 'string' ? parsed.artist : '';
			const featTrack = typeof parsed.track === 'string' ? parsed.track : '';
			const featAlbum = typeof parsed.album === 'string' ? parsed.album : '';
			if (featArtist && featTrack) {
				const ch = trackChanges.get(normalizeTrackKey(featArtist, featTrack));
				if (ch) {
					parsed.artist = ch.newArtistName;
					parsed.track = ch.newTrackName;
					if (ch.newAlbumName) parsed.album = ch.newAlbumName;
					dirty = true;
				}
			} else if (featArtist && featAlbum) {
				const ch = albumChanges.get(normalizeAlbumKey(featArtist, featAlbum));
				if (ch) {
					parsed.artist = ch.newArtistName;
					parsed.album = ch.newAlbumName;
					dirty = true;
				}
			} else if (featArtist) {
				const ch = artistChanges.get(normalizeKeyPart(featArtist));
				if (ch) {
					parsed.artist = ch.newArtistName;
					dirty = true;
				}
			}
			if (dirty) {
				tx.update(actors)
					.set({ featuredItemJson: JSON.stringify(parsed) })
					.where(eq(actors.id, actorId))
					.run();
			}
		} catch {
			// ignore malformed featuredItemJson
		}
	}
}

export const NORM_KEY_V2_META_KEY = 'norm_key_v2_album_artist';

export interface NormalizationV2BackfillResult {
	ran: boolean;
	releasesMerged: number;
	scrobblesUpdated: number;
	feedbackUpdated: number;
	tagsUpdated: number;
	obsessionsUpdated: number;
}

export function runNormalizationV2Backfill(): NormalizationV2BackfillResult {
	const existingFlag = db
		.select({ key: systemMeta.key })
		.from(systemMeta)
		.where(eq(systemMeta.key, NORM_KEY_V2_META_KEY))
		.limit(1)
		.get();
	if (existingFlag) {
		return {
			ran: false,
			releasesMerged: 0,
			scrobblesUpdated: 0,
			feedbackUpdated: 0,
			tagsUpdated: 0,
			obsessionsUpdated: 0
		};
	}

	return db.transaction(
		(tx): NormalizationV2BackfillResult => {
			let releasesMerged = 0;
			let scrobblesUpdated = 0;
			let feedbackUpdated = 0;
			let tagsUpdated = 0;
			let obsessionsUpdated = 0;

			// 1. Re-key and merge colliding releases
			const allReleases = tx.select().from(releases).all();
			const releaseGroups = new Map<string, Array<typeof releases.$inferSelect>>();
			for (const rel of allReleases) {
				const newKey = normalizeAlbumKey(rel.artistName, rel.albumName);
				let list = releaseGroups.get(newKey);
				if (!list) {
					list = [];
					releaseGroups.set(newKey, list);
				}
				list.push(rel);
			}

			const survivorUpdates: Array<{
				id: string;
				oldKey: string;
				newKey: string;
				coverUrl: string | null;
				mbid: string | null;
			}> = [];
			for (const [newKey, group] of releaseGroups) {
				group.sort((a, b) => {
					const coverDiff = Number(Boolean(b.coverUrl)) - Number(Boolean(a.coverUrl));
					if (coverDiff !== 0) return coverDiff;
					const mbidDiff = Number(Boolean(b.mbid)) - Number(Boolean(a.mbid));
					if (mbidDiff !== 0) return mbidDiff;
					return a.id.localeCompare(b.id);
				});
				const survivor = group[0];
				let mergedCover = survivor.coverUrl ?? null;
				let mergedMbid = survivor.mbid ?? null;

				for (let i = 1; i < group.length; i += 1) {
					const loser = group[i];
					if (!mergedCover && loser.coverUrl) mergedCover = loser.coverUrl;
					if (!mergedMbid && loser.mbid) mergedMbid = loser.mbid;
					tx.update(scrobbles)
						.set({ releaseId: survivor.id })
						.where(eq(scrobbles.releaseId, loser.id))
						.run();
					tx.update(nowPlaying)
						.set({ releaseId: survivor.id })
						.where(eq(nowPlaying.releaseId, loser.id))
						.run();
					tx.update(trackFeedback)
						.set({ releaseId: survivor.id })
						.where(eq(trackFeedback.releaseId, loser.id))
						.run();
					tx.update(obsessions)
						.set({ releaseId: survivor.id })
						.where(eq(obsessions.releaseId, loser.id))
						.run();
					tx.delete(releases).where(eq(releases.id, loser.id)).run();
					releasesMerged += 1;
				}

				if (
					survivor.normalizedKey !== newKey ||
					mergedCover !== (survivor.coverUrl ?? null) ||
					mergedMbid !== (survivor.mbid ?? null)
				) {
					survivorUpdates.push({
						id: survivor.id,
						oldKey: survivor.normalizedKey,
						newKey,
						coverUrl: mergedCover,
						mbid: mergedMbid
					});
				}
			}

			// Two-phase key update avoids transient UNIQUE collisions during swaps
			for (const u of survivorUpdates) {
				if (u.oldKey !== u.newKey) {
					tx.update(releases)
						.set({ normalizedKey: `__v2tmp__${u.id}` })
						.where(eq(releases.id, u.id))
						.run();
				}
			}
			for (const u of survivorUpdates) {
				tx.update(releases)
					.set({ normalizedKey: u.newKey, coverUrl: u.coverUrl, mbid: u.mbid })
					.where(eq(releases.id, u.id))
					.run();
			}

			// 2. Recompute scrobbles normalized keys & remap albumArtist releases
			const releaseByKey = new Map<string, string>();
			for (const rel of tx
				.select({ id: releases.id, key: releases.normalizedKey })
				.from(releases)
				.all()) {
				releaseByKey.set(rel.key, rel.id);
			}
			const allScrobbles = tx
				.select({
					id: scrobbles.id,
					artistName: scrobbles.artistName,
					trackName: scrobbles.trackName,
					albumName: scrobbles.albumName,
					albumArtist: scrobbles.albumArtist,
					normalizedArtistKey: scrobbles.normalizedArtistKey,
					normalizedTrackKey: scrobbles.normalizedTrackKey,
					releaseId: scrobbles.releaseId
				})
				.from(scrobbles)
				.all();

			for (const s of allScrobbles) {
				const nextArtistKey = normalizeKeyPart(s.artistName);
				const nextTrackKey = normalizeTrackKey(s.artistName, s.trackName);
				let nextReleaseId = s.releaseId ?? null;
				const cleanAlbum = s.albumName.trim();
				const cleanAlbumArtist = s.albumArtist?.trim() || '';
				if (cleanAlbum && cleanAlbumArtist) {
					const targetKey = normalizeAlbumKey(cleanAlbumArtist, cleanAlbum);
					let targetReleaseId = releaseByKey.get(targetKey) ?? null;
					if (!targetReleaseId) {
						targetReleaseId = crypto.randomUUID();
						tx.insert(releases)
							.values({
								id: targetReleaseId,
								artistName: cleanAlbumArtist,
								albumName: cleanAlbum,
								normalizedKey: targetKey
							})
							.onConflictDoNothing({ target: releases.normalizedKey })
							.run();
						const found = tx
							.select({ id: releases.id })
							.from(releases)
							.where(eq(releases.normalizedKey, targetKey))
							.limit(1)
							.get();
						targetReleaseId = found?.id ?? targetReleaseId;
						releaseByKey.set(targetKey, targetReleaseId);
					}
					nextReleaseId = targetReleaseId;
				}
				if (
					nextArtistKey !== s.normalizedArtistKey ||
					nextTrackKey !== s.normalizedTrackKey ||
					nextReleaseId !== (s.releaseId ?? null)
				) {
					tx.update(scrobbles)
						.set({
							normalizedArtistKey: nextArtistKey,
							normalizedTrackKey: nextTrackKey,
							releaseId: nextReleaseId
						})
						.where(eq(scrobbles.id, s.id))
						.run();
					scrobblesUpdated += 1;
				}
			}

			// 3. Recompute track_feedback normalizedTrackKey and merge collisions
			const allFeedback = tx.select().from(trackFeedback).all();
			const fbGroups = new Map<string, Array<typeof trackFeedback.$inferSelect>>();
			for (const fb of allFeedback) {
				const newKey = normalizeTrackKey(fb.artistName, fb.trackName);
				const gk = `${fb.actorId}\0${newKey}`;
				let list = fbGroups.get(gk);
				if (!list) {
					list = [];
					fbGroups.set(gk, list);
				}
				list.push(fb);
			}
			const fbUpdates: Array<{ id: string; oldKey: string; newKey: string }> = [];
			for (const [gk, group] of fbGroups) {
				const newKey = gk.slice(gk.indexOf('\0') + 1);
				group.sort((a, b) => {
					const scoreDiff = b.score - a.score;
					if (scoreDiff !== 0) return scoreDiff;
					const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
					if (timeDiff !== 0) return timeDiff;
					return a.id.localeCompare(b.id);
				});
				const winner = group[0];
				for (let i = 1; i < group.length; i += 1) {
					tx.delete(trackFeedback).where(eq(trackFeedback.id, group[i].id)).run();
					feedbackUpdated += 1;
				}
				if (winner.normalizedTrackKey !== newKey) {
					fbUpdates.push({ id: winner.id, oldKey: winner.normalizedTrackKey, newKey });
				}
			}
			for (const u of fbUpdates) {
				tx.update(trackFeedback)
					.set({ normalizedTrackKey: `__v2tmp__${u.id}` })
					.where(eq(trackFeedback.id, u.id))
					.run();
			}
			for (const u of fbUpdates) {
				tx.update(trackFeedback)
					.set({ normalizedTrackKey: u.newKey })
					.where(eq(trackFeedback.id, u.id))
					.run();
				feedbackUpdated += 1;
			}

			// 4. Recompute user_tags normalizedEntityKey and merge collisions
			const allTags = tx.select().from(userTags).all();
			const tagGroups = new Map<string, Array<typeof userTags.$inferSelect>>();
			for (const tag of allTags) {
				const newKey =
					tag.entityType === 'artist'
						? normalizeKeyPart(tag.entityArtistName)
						: tag.entityType === 'album'
							? normalizeAlbumKey(tag.entityArtistName, tag.entityName)
							: normalizeTrackKey(tag.entityArtistName, tag.entityName);
				const gk = `${tag.actorId}\0${tag.entityType}\0${tag.normalizedTag}\0${newKey}`;
				let list = tagGroups.get(gk);
				if (!list) {
					list = [];
					tagGroups.set(gk, list);
				}
				list.push(tag);
			}
			const tagUpdates: Array<{ id: string; newKey: string }> = [];
			for (const [gk, group] of tagGroups) {
				const newKey = gk.slice(gk.lastIndexOf('\0') + 1);
				group.sort((a, b) => {
					const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
					if (timeDiff !== 0) return timeDiff;
					return a.id.localeCompare(b.id);
				});
				const winner = group[0];
				for (let i = 1; i < group.length; i += 1) {
					tx.delete(userTags).where(eq(userTags.id, group[i].id)).run();
					tagsUpdated += 1;
				}
				if (winner.normalizedEntityKey !== newKey) {
					tagUpdates.push({ id: winner.id, newKey });
				}
			}
			for (const u of tagUpdates) {
				tx.update(userTags)
					.set({ normalizedEntityKey: `__v2tmp__${u.id}` })
					.where(eq(userTags.id, u.id))
					.run();
			}
			for (const u of tagUpdates) {
				tx.update(userTags)
					.set({ normalizedEntityKey: u.newKey })
					.where(eq(userTags.id, u.id))
					.run();
				tagsUpdated += 1;
			}

			// 5. Recompute obsessions normalizedTrackKey
			const allObsessions = tx.select().from(obsessions).all();
			for (const obs of allObsessions) {
				const nextKey = normalizeTrackKey(obs.artistName, obs.trackName);
				if (obs.normalizedTrackKey !== nextKey) {
					tx.update(obsessions)
						.set({ normalizedTrackKey: nextKey })
						.where(eq(obsessions.id, obs.id))
						.run();
					obsessionsUpdated += 1;
				}
			}

			// 6. Clear entity_metadata cache so stale keys refresh cleanly
			tx.delete(entityMetadata).run();

			// 7. Record completion flag
			tx.insert(systemMeta)
				.values({
					key: NORM_KEY_V2_META_KEY,
					value: '1',
					updatedAt: new Date()
				})
				.run();

			return {
				ran: true,
				releasesMerged,
				scrobblesUpdated,
				feedbackUpdated,
				tagsUpdated,
				obsessionsUpdated
			};
		},
		{ behavior: 'immediate' }
	);
}
