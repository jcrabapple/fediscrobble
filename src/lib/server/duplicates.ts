import { and, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import { db } from './db';
import { releases, scrobbles } from './db/schema';
import { normalizeKeyPart } from './metadata';
import {
	bulkDeleteScrobbles,
	dispatchEditSyncHooks,
	parseStoredArtistMbids,
	type FederatedScrobblePayload,
	type ScrobbleVisibility
} from './scrobble';
import {
	DEFAULT_DUPLICATE_WINDOW_SECONDS,
	MAX_DUPLICATE_DELETE_BATCH,
	type DuplicateClusterDto,
	type DuplicateMatchReason,
	type DuplicatePlayDto,
	type DuplicateScanResponse,
	type MergeCleanClusterInput
} from '#lib/duplicates';

const DEFAULT_SCAN_LIMIT = 1000;
const MAX_SCAN_LIMIT = 2000;
const MAX_BOUNDARY_EXTENSION_ROWS = 500;
const MIN_WINDOW_SECONDS = 1;
const MAX_WINDOW_SECONDS = 600;

interface RawScrobbleScanRow {
	id: string;
	trackName: string;
	artistName: string;
	albumName: string;
	albumArtist: string | null;
	normalizedTrackKey: string;
	recordingMbid: string | null;
	trackMbId: string | null;
	artistMbidsJson: string | null;
	isrc: string | null;
	originUrl: string | null;
	mediaPlayer: string | null;
	durationMs: number | null;
	releaseId: string | null;
	source: string;
	visibility: string;
	listenedAt: Date;
	apActivityUri: string | null;
	atprotoUri: string | null;
	atprotoAlphaUri: string | null;
}

export interface ScanDuplicatesOptions {
	windowSeconds?: number;
	cursor?: string | null;
	limit?: number;
}

export interface ParsedCursor {
	listenedAtMs: number;
	id: string;
}

export function parseScanCursor(raw: string | null | undefined): ParsedCursor | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	const sep = trimmed.indexOf(':');
	if (sep <= 0 || sep === trimmed.length - 1) return null;
	const ms = Number(trimmed.slice(0, sep));
	const id = trimmed.slice(sep + 1);
	if (!Number.isFinite(ms) || !Number.isInteger(ms) || !id) return null;
	return { listenedAtMs: ms, id };
}

export function encodeScanCursor(listenedAtMs: number, id: string): string {
	return `${listenedAtMs}:${id}`;
}

export function normalizeWindowSeconds(raw: number | string | null | undefined): number {
	if (raw === null || raw === undefined || raw === '') return DEFAULT_DUPLICATE_WINDOW_SECONDS;
	const parsed = typeof raw === 'number' ? raw : Number(raw);
	if (!Number.isFinite(parsed)) return DEFAULT_DUPLICATE_WINDOW_SECONDS;
	return Math.max(MIN_WINDOW_SECONDS, Math.min(MAX_WINDOW_SECONDS, Math.round(parsed)));
}

function hasNonEmptyString(value: string | null | undefined): boolean {
	return typeof value === 'string' && value.trim().length > 0;
}

function countFederationUris(
	row: Pick<RawScrobbleScanRow, 'apActivityUri' | 'atprotoUri' | 'atprotoAlphaUri'>
): number {
	let count = 0;
	if (hasNonEmptyString(row.apActivityUri)) count++;
	if (hasNonEmptyString(row.atprotoUri)) count++;
	if (hasNonEmptyString(row.atprotoAlphaUri)) count++;
	return count;
}

export function computeMetadataScore(
	row: Pick<
		RawScrobbleScanRow,
		| 'albumName'
		| 'albumArtist'
		| 'recordingMbid'
		| 'trackMbId'
		| 'artistMbidsJson'
		| 'isrc'
		| 'originUrl'
		| 'durationMs'
		| 'releaseId'
		| 'apActivityUri'
		| 'atprotoUri'
		| 'atprotoAlphaUri'
	>
): { score: number; artistMbidsCount: number } {
	const artistMbidsCount = parseStoredArtistMbids(row.artistMbidsJson).length;
	let score = 0;
	if (hasNonEmptyString(row.albumName)) score += 1;
	if (hasNonEmptyString(row.albumArtist)) score += 1;
	if (hasNonEmptyString(row.recordingMbid)) score += 1;
	if (hasNonEmptyString(row.trackMbId)) score += 1;
	if (artistMbidsCount > 0) score += 1;
	if (hasNonEmptyString(row.isrc)) score += 1;
	if (hasNonEmptyString(row.originUrl)) score += 1;
	if (typeof row.durationMs === 'number' && row.durationMs > 0) score += 1;
	if (hasNonEmptyString(row.releaseId)) score += 1;
	score += countFederationUris(row);
	return { score, artistMbidsCount };
}

function selectSuggestedKeeper(rows: Array<{ row: RawScrobbleScanRow; score: number }>): string {
	const sorted = [...rows].sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		const fedDiff = countFederationUris(b.row) - countFederationUris(a.row);
		if (fedDiff !== 0) return fedDiff;
		const timeDiff = a.row.listenedAt.getTime() - b.row.listenedAt.getTime();
		if (timeDiff !== 0) return timeDiff;
		return a.row.id.localeCompare(b.row.id);
	});
	return sorted[0].row.id;
}

function toPlayDto(
	row: RawScrobbleScanRow,
	score: number,
	artistMbidsCount: number
): DuplicatePlayDto {
	const listenedAtMs = row.listenedAt.getTime();
	return {
		id: row.id,
		trackName: row.trackName,
		artistName: row.artistName,
		albumName: row.albumName,
		albumArtist: row.albumArtist,
		normalizedTrackKey: row.normalizedTrackKey,
		recordingMbid: row.recordingMbid,
		trackMbId: row.trackMbId,
		artistMbidsCount,
		hasArtistMbids: artistMbidsCount > 0,
		isrc: row.isrc,
		originUrl: row.originUrl,
		mediaPlayer: row.mediaPlayer,
		durationMs: row.durationMs,
		releaseId: row.releaseId,
		source: row.source,
		visibility: row.visibility,
		listenedAt: row.listenedAt.toISOString(),
		listenedAtMs,
		hasApActivityUri: hasNonEmptyString(row.apActivityUri),
		hasAtprotoUri: hasNonEmptyString(row.atprotoUri),
		hasAtprotoAlphaUri: hasNonEmptyString(row.atprotoAlphaUri),
		metadataScore: score
	};
}

class UnionFind {
	private parent: Int32Array;

	constructor(size: number) {
		this.parent = new Int32Array(size);
		for (let i = 0; i < size; i++) {
			this.parent[i] = i;
		}
	}

	find(x: number): number {
		let root = x;
		while (this.parent[root] !== root) {
			root = this.parent[root];
		}
		let curr = x;
		while (this.parent[curr] !== root) {
			const next = this.parent[curr];
			this.parent[curr] = root;
			curr = next;
		}
		return root;
	}

	union(a: number, b: number): void {
		const ra = this.find(a);
		const rb = this.find(b);
		if (ra !== rb) {
			this.parent[rb] = ra;
		}
	}
}

function groupRowsIntoClusters(
	rows: RawScrobbleScanRow[],
	windowMs: number
): DuplicateClusterDto[] {
	if (rows.length < 2) return [];

	// Sort ascending by listenedAt, then id for linear sliding-window grouping
	const ascRows = [...rows].sort((a, b) => {
		const timeDiff = a.listenedAt.getTime() - b.listenedAt.getTime();
		if (timeDiff !== 0) return timeDiff;
		return a.id.localeCompare(b.id);
	});

	const uf = new UnionFind(ascRows.length);
	const clusterMinMs = new Float64Array(ascRows.length);
	for (let i = 0; i < ascRows.length; i++) {
		clusterMinMs[i] = ascRows[i].listenedAt.getTime();
	}
	const pairReasons = new Map<number, Set<DuplicateMatchReason>>();

	const unionWithMinMs = (idxA: number, idxB: number) => {
		const ra = uf.find(idxA);
		const rb = uf.find(idxB);
		if (ra === rb) return;
		const minMs = Math.min(clusterMinMs[ra], clusterMinMs[rb]);
		uf.union(ra, rb);
		const root = uf.find(ra);
		clusterMinMs[root] = minMs;
	};

	const recordReason = (idxA: number, idxB: number, reason: DuplicateMatchReason) => {
		unionWithMinMs(idxA, idxB);
		let set = pairReasons.get(idxA);
		if (!set) {
			set = new Set();
			pairReasons.set(idxA, set);
		}
		set.add(reason);
		let setB = pairReasons.get(idxB);
		if (!setB) {
			setB = new Set();
			pairReasons.set(idxB, setB);
		}
		setB.add(reason);
	};

	const mbidActive = new Map<string, number[]>();
	const isrcActive = new Map<string, number[]>();
	const trackKeyActive = new Map<string, number[]>();

	const keysForRow = (row: RawScrobbleScanRow) => ({
		mbid: hasNonEmptyString(row.recordingMbid) ? row.recordingMbid!.trim().toLowerCase() : null,
		isrc: hasNonEmptyString(row.isrc) ? row.isrc!.trim().toUpperCase() : null,
		trackKey: hasNonEmptyString(row.normalizedTrackKey) ? row.normalizedTrackKey.trim() : null,
		titleKey: hasNonEmptyString(row.trackName) ? normalizeKeyPart(row.trackName) : null
	});

	const removeFromBucket = (map: Map<string, number[]>, key: string | null, idx: number) => {
		if (!key) return;
		const list = map.get(key);
		if (!list) return;
		if (list[0] === idx) {
			list.shift();
		} else {
			const pos = list.indexOf(idx);
			if (pos !== -1) list.splice(pos, 1);
		}
		if (list.length === 0) {
			map.delete(key);
		}
	};

	const canPairRows = (candIdx: number, curIdx: number, reason: DuplicateMatchReason): boolean => {
		const curMs = ascRows[curIdx].listenedAt.getTime();
		const candMs = ascRows[candIdx].listenedAt.getTime();
		const deltaMs = curMs - candMs;
		if (deltaMs > windowMs) return false;
		// Prevent unbounded transitive Union-Find chaining past windowMs
		if (curMs - clusterMinMs[uf.find(candIdx)] > windowMs) return false;

		// Duration-aware repeat guard: legitimate back-to-back repeats of short tracks are not duplicates
		const d1 = ascRows[candIdx].durationMs;
		const d2 = ascRows[curIdx].durationMs;
		const pos1 = typeof d1 === 'number' && Number.isFinite(d1) && d1 > 0 ? d1 : null;
		const pos2 = typeof d2 === 'number' && Number.isFinite(d2) && d2 > 0 ? d2 : null;
		const minDur = pos1 !== null && pos2 !== null ? Math.min(pos1, pos2) : (pos1 ?? pos2);
		if (minDur !== null && deltaMs >= Math.max(5_000, Math.floor(minDur * 0.85))) {
			return false;
		}

		// Require matching track key, normalized title, or whole-word title prefix when pairing by ISRC
		if (reason === 'isrc') {
			const kc = rowKeys[candIdx];
			const ki = rowKeys[curIdx];
			const sameTrackKey = Boolean(kc.trackKey && ki.trackKey && kc.trackKey === ki.trackKey);
			const sameTitleKey = Boolean(kc.titleKey && ki.titleKey && kc.titleKey === ki.titleKey);
			let prefixTitleMatch = false;
			if (!sameTrackKey && !sameTitleKey && kc.titleKey && ki.titleKey) {
				const shorter = kc.titleKey.length <= ki.titleKey.length ? kc.titleKey : ki.titleKey;
				const longer = kc.titleKey.length <= ki.titleKey.length ? ki.titleKey : kc.titleKey;
				prefixTitleMatch = shorter.length >= 4 && longer.startsWith(`${shorter} `);
			}
			if (!sameTrackKey && !sameTitleKey && !prefixTitleMatch) return false;
		}

		return true;
	};

	const addAndMatch = (
		map: Map<string, number[]>,
		key: string | null,
		idx: number,
		reason: DuplicateMatchReason
	) => {
		if (!key) return;
		let list = map.get(key);
		if (list && list.length > 0) {
			// Match against the most recent compatible active play sharing this key
			for (let j = list.length - 1; j >= 0; j -= 1) {
				if (canPairRows(list[j], idx, reason)) {
					recordReason(list[j], idx, reason);
					break;
				}
			}
			list.push(idx);
		} else {
			list = [idx];
			map.set(key, list);
		}
	};

	const rowKeys = ascRows.map(keysForRow);
	let left = 0;

	for (let i = 0; i < ascRows.length; i++) {
		const currentMs = ascRows[i].listenedAt.getTime();
		while (left < i && currentMs - ascRows[left].listenedAt.getTime() > windowMs) {
			const leftKeys = rowKeys[left];
			removeFromBucket(mbidActive, leftKeys.mbid, left);
			removeFromBucket(isrcActive, leftKeys.isrc, left);
			removeFromBucket(trackKeyActive, leftKeys.trackKey, left);
			left++;
		}

		const keys = rowKeys[i];
		addAndMatch(mbidActive, keys.mbid, i, 'recordingMbid');
		addAndMatch(isrcActive, keys.isrc, i, 'isrc');
		addAndMatch(trackKeyActive, keys.trackKey, i, 'normalizedTrackKey');
	}

	const components = new Map<number, number[]>();
	for (let i = 0; i < ascRows.length; i++) {
		const root = uf.find(i);
		let members = components.get(root);
		if (!members) {
			members = [];
			components.set(root, members);
		}
		members.push(i);
	}

	const clusters: Array<{ maxMs: number; cluster: DuplicateClusterDto }> = [];

	for (const memberIndices of components.values()) {
		if (memberIndices.length < 2) continue;

		const reasons = new Set<DuplicateMatchReason>();
		const scored = memberIndices.map((idx) => {
			const row = ascRows[idx];
			const rSet = pairReasons.get(idx);
			if (rSet) {
				for (const r of rSet) reasons.add(r);
			}
			const { score, artistMbidsCount } = computeMetadataScore(row);
			return { row, score, artistMbidsCount };
		});

		const suggestedKeeperId = selectSuggestedKeeper(scored);
		const keeperEntry = scored.find((entry) => entry.row.id === suggestedKeeperId) ?? scored[0];
		const minMs = scored[0].row.listenedAt.getTime();
		const maxMs = scored[scored.length - 1].row.listenedAt.getTime();

		const plays = scored.map((entry) => toPlayDto(entry.row, entry.score, entry.artistMbidsCount));

		clusters.push({
			maxMs,
			cluster: {
				id: `cluster:${suggestedKeeperId}`,
				trackName: keeperEntry.row.trackName,
				artistName: keeperEntry.row.artistName,
				spanMs: Math.max(0, maxMs - minMs),
				matchReasons: [...reasons],
				suggestedKeeperId,
				plays
			}
		});
	}

	// Newest clusters first
	clusters.sort((a, b) => {
		if (b.maxMs !== a.maxMs) return b.maxMs - a.maxMs;
		return a.cluster.id.localeCompare(b.cluster.id);
	});

	return clusters.map((entry) => entry.cluster);
}

const SCROBBLE_SCAN_COLUMNS = {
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
	mediaPlayer: scrobbles.mediaPlayer,
	durationMs: scrobbles.durationMs,
	releaseId: scrobbles.releaseId,
	source: scrobbles.source,
	visibility: scrobbles.visibility,
	listenedAt: scrobbles.listenedAt,
	apActivityUri: scrobbles.apActivityUri,
	atprotoUri: scrobbles.atprotoUri,
	atprotoAlphaUri: scrobbles.atprotoAlphaUri
};

function buildAfterCursorCondition(cursor: ParsedCursor) {
	const cursorDate = new Date(cursor.listenedAtMs);
	return or(
		lt(scrobbles.listenedAt, cursorDate),
		and(eq(scrobbles.listenedAt, cursorDate), lt(scrobbles.id, cursor.id))
	);
}

/**
 * Strictly read-only paginated scan of an actor's scrobble history for duplicate clusters.
 */
export function scanDuplicateScrobbles(
	actorId: string,
	options: ScanDuplicatesOptions = {}
): DuplicateScanResponse {
	const windowSeconds = normalizeWindowSeconds(options.windowSeconds);
	const windowMs = windowSeconds * 1000;
	const limit = Math.max(
		1,
		Math.min(MAX_SCAN_LIMIT, Math.floor(options.limit ?? DEFAULT_SCAN_LIMIT))
	);
	const cursor = parseScanCursor(options.cursor);

	const totalRow = db
		.select({ total: sql<number>`count(*)` })
		.from(scrobbles)
		.where(eq(scrobbles.actorId, actorId))
		.get();
	const totalScrobbles = Number(totalRow?.total ?? 0);

	const baseWhere = cursor
		? and(eq(scrobbles.actorId, actorId), buildAfterCursorCondition(cursor))
		: eq(scrobbles.actorId, actorId);

	const fetched = db
		.select(SCROBBLE_SCAN_COLUMNS)
		.from(scrobbles)
		.where(baseWhere)
		.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
		.limit(limit + 1)
		.all();

	let hasMore = fetched.length > limit;
	const pageRows = hasMore ? fetched.slice(0, limit) : fetched;

	// Extend boundary across rows within windowMs of the tail so no cluster is split across pages.
	if (hasMore && pageRows.length > 0) {
		let extended = 0;
		while (extended < MAX_BOUNDARY_EXTENSION_ROWS) {
			const tail = pageRows[pageRows.length - 1];
			const tailMs = tail.listenedAt.getTime();
			const floorDate = new Date(tailMs - windowMs);

			const boundaryRows = db
				.select(SCROBBLE_SCAN_COLUMNS)
				.from(scrobbles)
				.where(
					and(
						eq(scrobbles.actorId, actorId),
						buildAfterCursorCondition({ listenedAtMs: tailMs, id: tail.id }),
						gte(scrobbles.listenedAt, floorDate)
					)
				)
				.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
				.limit(MAX_BOUNDARY_EXTENSION_ROWS - extended)
				.all();

			if (boundaryRows.length === 0) {
				break;
			}

			pageRows.push(...boundaryRows);
			extended += boundaryRows.length;
		}

		// Re-check whether any rows remain after the extended tail.
		const finalTail = pageRows[pageRows.length - 1];
		const probe = db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(
				and(
					eq(scrobbles.actorId, actorId),
					buildAfterCursorCondition({
						listenedAtMs: finalTail.listenedAt.getTime(),
						id: finalTail.id
					})
				)
			)
			.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
			.limit(1)
			.get();
		hasMore = Boolean(probe);
	}

	const clusters = groupRowsIntoClusters(pageRows, windowMs);
	const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
	const nextCursor =
		hasMore && lastRow ? encodeScanCursor(lastRow.listenedAt.getTime(), lastRow.id) : null;

	return {
		clusters,
		scannedCount: pageRows.length,
		totalScrobbles,
		nextCursor,
		hasMore,
		windowSeconds
	};
}

export interface MergeCleanDuplicatesInput {
	clusters: MergeCleanClusterInput[];
	mergeMetadata?: boolean;
}

export type MergeCleanDuplicatesResult =
	| { status: 'ok'; deleted: number; merged: number; mergedFields: number }
	| { status: 'invalid'; error: string };

/**
 * Merges missing metadata from deleted duplicates onto each kept play (when enabled),
 * triggers edit sync hooks for modified keepers, and deletes redundant rows via
 * `bulkDeleteScrobbles` (respecting its 200-row cap and AP/ATProto delete hooks).
 */
export function mergeAndCleanDuplicates(
	actorId: string,
	input: MergeCleanDuplicatesInput
): MergeCleanDuplicatesResult {
	if (!Array.isArray(input.clusters) || input.clusters.length === 0) {
		return { status: 'invalid', error: 'Provide at least one duplicate cluster to clean.' };
	}
	if (input.clusters.length > MAX_DUPLICATE_DELETE_BATCH) {
		return {
			status: 'invalid',
			error: `At most ${MAX_DUPLICATE_DELETE_BATCH} clusters can be cleaned in one batch.`
		};
	}

	const mergeMetadata = input.mergeMetadata !== false;
	const normalizedClusters: Array<{ keepId: string; deleteIds: string[] }> = [];
	const keepIdSet = new Set<string>();
	const allDeleteIdsSet = new Set<string>();

	for (const cluster of input.clusters) {
		const keepId = typeof cluster.keep_id === 'string' ? cluster.keep_id.trim() : '';
		if (!keepId) {
			return { status: 'invalid', error: 'Each cluster must specify a valid keep_id.' };
		}
		if (keepIdSet.has(keepId)) {
			return { status: 'invalid', error: 'Duplicate keep_id across clusters is not allowed.' };
		}
		if (!Array.isArray(cluster.delete_ids)) {
			return { status: 'invalid', error: 'Each cluster must specify delete_ids as an array.' };
		}
		const deleteIds = [
			...new Set(
				cluster.delete_ids
					.filter((v): v is string => typeof v === 'string')
					.map((v) => v.trim())
					.filter(Boolean)
			)
		];
		if (deleteIds.length === 0) {
			return { status: 'invalid', error: 'Each cluster must include at least one delete_id.' };
		}
		if (deleteIds.includes(keepId)) {
			return { status: 'invalid', error: 'A kept scrobble ID cannot also be in delete_ids.' };
		}

		keepIdSet.add(keepId);
		for (const delId of deleteIds) {
			if (allDeleteIdsSet.has(delId)) {
				return {
					status: 'invalid',
					error: 'A scrobble ID cannot appear in delete_ids of multiple clusters.'
				};
			}
			allDeleteIdsSet.add(delId);
		}
		normalizedClusters.push({ keepId, deleteIds });
	}

	for (const keepId of keepIdSet) {
		if (allDeleteIdsSet.has(keepId)) {
			return {
				status: 'invalid',
				error: 'A scrobble ID cannot be kept in one cluster and deleted in another.'
			};
		}
	}

	const allDeleteIds = [...allDeleteIdsSet];
	if (allDeleteIds.length === 0) {
		return { status: 'invalid', error: 'Provide at least one scrobble ID to delete.' };
	}
	if (allDeleteIds.length > MAX_DUPLICATE_DELETE_BATCH) {
		return {
			status: 'invalid',
			error: `At most ${MAX_DUPLICATE_DELETE_BATCH} scrobbles can be deleted in one batch.`
		};
	}

	const editSyncPayloads: FederatedScrobblePayload[] = [];
	let mergedCount = 0;
	let mergedFieldsCount = 0;
	const verifiedDeleteIds: string[] = [];

	db.transaction(
		(tx) => {
			const allReferencedIds = [...keepIdSet, ...allDeleteIds];
			const rows = tx
				.select(SCROBBLE_SCAN_COLUMNS)
				.from(scrobbles)
				.where(and(eq(scrobbles.actorId, actorId), inArray(scrobbles.id, allReferencedIds)))
				.all();

			const rowById = new Map<string, RawScrobbleScanRow>();
			for (const row of rows) {
				rowById.set(row.id, row);
			}

			const now = new Date();
			const releaseIdsToLookup = new Set<string>();
			const pendingPayloads: Array<{
				row: RawScrobbleScanRow;
				effectiveReleaseId: string | null;
			}> = [];

			for (const cluster of normalizedClusters) {
				const keeper = rowById.get(cluster.keepId);
				if (!keeper) continue;

				const donors = cluster.deleteIds
					.map((id) => rowById.get(id))
					.filter((r): r is RawScrobbleScanRow => Boolean(r));
				if (donors.length === 0) continue;

				for (const donor of donors) {
					verifiedDeleteIds.push(donor.id);
				}

				if (!mergeMetadata) continue;

				// Sort donors deterministically: richest metadata first, then earliest timestamp
				const sortedDonors = [...donors].sort((a, b) => {
					const scoreA = computeMetadataScore(a).score;
					const scoreB = computeMetadataScore(b).score;
					if (scoreB !== scoreA) return scoreB - scoreA;
					const timeDiff = a.listenedAt.getTime() - b.listenedAt.getTime();
					if (timeDiff !== 0) return timeDiff;
					return a.id.localeCompare(b.id);
				});

				const patch: Partial<typeof scrobbles.$inferInsert> = {};
				let clusterMergedFields = 0;

				if (!hasNonEmptyString(keeper.albumName)) {
					const donor = sortedDonors.find((d) => hasNonEmptyString(d.albumName));
					if (donor) {
						patch.albumName = donor.albumName.trim();
						keeper.albumName = patch.albumName;
						clusterMergedFields++;
					}
				}
				if (!hasNonEmptyString(keeper.albumArtist)) {
					const donor = sortedDonors.find((d) => hasNonEmptyString(d.albumArtist));
					if (donor && donor.albumArtist) {
						patch.albumArtist = donor.albumArtist.trim();
						keeper.albumArtist = patch.albumArtist;
						clusterMergedFields++;
					}
				}
				if (!hasNonEmptyString(keeper.recordingMbid)) {
					const donor = sortedDonors.find((d) => hasNonEmptyString(d.recordingMbid));
					if (donor && donor.recordingMbid) {
						patch.recordingMbid = donor.recordingMbid.trim();
						keeper.recordingMbid = patch.recordingMbid;
						clusterMergedFields++;
					}
				}
				if (!hasNonEmptyString(keeper.trackMbId)) {
					const donor = sortedDonors.find((d) => hasNonEmptyString(d.trackMbId));
					if (donor && donor.trackMbId) {
						patch.trackMbId = donor.trackMbId.trim();
						keeper.trackMbId = patch.trackMbId;
						clusterMergedFields++;
					}
				}
				if (parseStoredArtistMbids(keeper.artistMbidsJson).length === 0) {
					const donor = sortedDonors.find(
						(d) => parseStoredArtistMbids(d.artistMbidsJson).length > 0
					);
					if (donor && donor.artistMbidsJson) {
						patch.artistMbidsJson = donor.artistMbidsJson;
						keeper.artistMbidsJson = patch.artistMbidsJson;
						clusterMergedFields++;
					}
				}
				if (!hasNonEmptyString(keeper.isrc)) {
					const donor = sortedDonors.find((d) => hasNonEmptyString(d.isrc));
					if (donor && donor.isrc) {
						patch.isrc = donor.isrc.trim();
						keeper.isrc = patch.isrc;
						clusterMergedFields++;
					}
				}
				if (!hasNonEmptyString(keeper.originUrl)) {
					const donor = sortedDonors.find((d) => hasNonEmptyString(d.originUrl));
					if (donor && donor.originUrl) {
						patch.originUrl = donor.originUrl.trim();
						keeper.originUrl = patch.originUrl;
						clusterMergedFields++;
					}
				}
				if (!(typeof keeper.durationMs === 'number' && keeper.durationMs > 0)) {
					const donor = sortedDonors.find(
						(d) => typeof d.durationMs === 'number' && d.durationMs > 0
					);
					if (donor && donor.durationMs) {
						patch.durationMs = donor.durationMs;
						keeper.durationMs = patch.durationMs;
						clusterMergedFields++;
					}
				}
				if (!hasNonEmptyString(keeper.releaseId)) {
					const donor = sortedDonors.find((d) => hasNonEmptyString(d.releaseId));
					if (donor && donor.releaseId) {
						patch.releaseId = donor.releaseId;
						keeper.releaseId = patch.releaseId;
						clusterMergedFields++;
					}
				}

				if (clusterMergedFields > 0) {
					patch.updatedAt = now;
					tx.update(scrobbles)
						.set(patch)
						.where(and(eq(scrobbles.id, keeper.id), eq(scrobbles.actorId, actorId)))
						.run();

					mergedCount++;
					mergedFieldsCount += clusterMergedFields;

					if (keeper.apActivityUri || keeper.atprotoUri || keeper.atprotoAlphaUri) {
						if (keeper.releaseId) {
							releaseIdsToLookup.add(keeper.releaseId);
						}
						pendingPayloads.push({
							row: { ...keeper },
							effectiveReleaseId: keeper.releaseId
						});
					}
				}
			}

			if (pendingPayloads.length > 0) {
				const releaseMbidById = new Map<string, string | null>();
				if (releaseIdsToLookup.size > 0) {
					const relRows = tx
						.select({ id: releases.id, mbid: releases.mbid })
						.from(releases)
						.where(inArray(releases.id, [...releaseIdsToLookup]))
						.all();
					for (const rel of relRows) {
						releaseMbidById.set(rel.id, rel.mbid ?? null);
					}
				}

				for (const item of pendingPayloads) {
					const row = item.row;
					editSyncPayloads.push({
						scrobbleId: row.id,
						actorId,
						trackName: row.trackName,
						artistName: row.artistName,
						albumName: row.albumName,
						albumArtist: row.albumArtist,
						durationMs: row.durationMs ?? null,
						releaseMbid: item.effectiveReleaseId
							? (releaseMbidById.get(item.effectiveReleaseId) ?? null)
							: null,
						recordingMbid: row.recordingMbid,
						trackMbId: row.trackMbId,
						artistMbids: parseStoredArtistMbids(row.artistMbidsJson),
						isrc: row.isrc,
						originUrl: row.originUrl,
						mediaPlayer: row.mediaPlayer ?? null,
						visibility: (row.visibility as ScrobbleVisibility) || 'public',
						listenedAt: row.listenedAt,
						apActivityUri: row.apActivityUri,
						atprotoUri: row.atprotoUri,
						atprotoAlphaUri: row.atprotoAlphaUri
					});
				}
			}
		},
		{ behavior: 'immediate' }
	);

	for (const payload of editSyncPayloads) {
		dispatchEditSyncHooks(payload);
	}

	if (verifiedDeleteIds.length === 0) {
		return { status: 'ok', deleted: 0, merged: mergedCount, mergedFields: mergedFieldsCount };
	}

	const deleteResult = bulkDeleteScrobbles(actorId, verifiedDeleteIds);
	if (deleteResult.status === 'invalid') {
		return deleteResult;
	}

	return {
		status: 'ok',
		deleted: deleteResult.deleted,
		merged: mergedCount,
		mergedFields: mergedFieldsCount
	};
}
