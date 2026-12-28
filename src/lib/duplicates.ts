export const DUPLICATE_WINDOW_PRESETS = [
	{ seconds: 120, label: '120s' },
	{ seconds: 300, label: '5m' },
	{ seconds: 600, label: '10m' }
] as const;

export const DEFAULT_DUPLICATE_WINDOW_SECONDS = 120;
export const MAX_DUPLICATE_DELETE_BATCH = 200;

export type DuplicateMatchReason = 'recordingMbid' | 'isrc' | 'normalizedTrackKey';

export type MergeableFieldKey =
	| 'albumName'
	| 'albumArtist'
	| 'recordingMbid'
	| 'trackMbId'
	| 'artistMbidsJson'
	| 'isrc'
	| 'originUrl'
	| 'durationMs'
	| 'releaseId';

export interface DuplicatePlayDto {
	id: string;
	trackName: string;
	artistName: string;
	albumName: string;
	albumArtist: string | null;
	normalizedTrackKey: string;
	recordingMbid: string | null;
	trackMbId: string | null;
	artistMbidsCount: number;
	hasArtistMbids: boolean;
	isrc: string | null;
	originUrl: string | null;
	mediaPlayer: string | null;
	durationMs: number | null;
	releaseId: string | null;
	source: string;
	visibility: string;
	listenedAt: string;
	listenedAtMs: number;
	hasApActivityUri: boolean;
	hasAtprotoUri: boolean;
	hasAtprotoAlphaUri: boolean;
	metadataScore: number;
}

export interface DuplicateClusterDto {
	id: string;
	trackName: string;
	artistName: string;
	spanMs: number;
	matchReasons: DuplicateMatchReason[];
	suggestedKeeperId: string;
	plays: DuplicatePlayDto[];
}

export interface DuplicateScanResponse {
	clusters: DuplicateClusterDto[];
	scannedCount: number;
	totalScrobbles: number;
	nextCursor: string | null;
	hasMore: boolean;
	windowSeconds: number;
}

export interface MergeCleanClusterInput {
	keep_id: string;
	delete_ids: string[];
}

export interface MergeCleanResponse {
	deleted: number;
	merged: number;
	merged_fields: number;
}

export interface CleanupReviewItem {
	cluster: DuplicateClusterDto;
	keeper: DuplicatePlayDto;
	deletes: DuplicatePlayDto[];
	mergeFields: MergeableFieldKey[];
}

export interface CleanupProgressState {
	phase: 'review' | 'running' | 'done';
	currentBatch: number;
	totalBatches: number;
	deletedSoFar: number;
	totalToDelete: number;
	mergedPlays: number;
	mergedFields: number;
	stopped: boolean;
	error: string | null;
}

export const MERGEABLE_FIELD_LABELS: Record<MergeableFieldKey, string> = {
	albumName: 'Album',
	albumArtist: 'Album artist',
	recordingMbid: 'Recording MBID',
	trackMbId: 'Track MBID',
	artistMbidsJson: 'Artist MBIDs',
	isrc: 'ISRC',
	originUrl: 'Origin URL',
	durationMs: 'Duration',
	releaseId: 'Artwork link'
};

function hasText(value: string | null | undefined): boolean {
	return typeof value === 'string' && value.trim().length > 0;
}

export function isPlayFieldPopulated(play: DuplicatePlayDto, key: MergeableFieldKey): boolean {
	switch (key) {
		case 'albumName':
			return hasText(play.albumName);
		case 'albumArtist':
			return hasText(play.albumArtist);
		case 'recordingMbid':
			return hasText(play.recordingMbid);
		case 'trackMbId':
			return hasText(play.trackMbId);
		case 'artistMbidsJson':
			return play.hasArtistMbids;
		case 'isrc':
			return hasText(play.isrc);
		case 'originUrl':
			return hasText(play.originUrl);
		case 'durationMs':
			return typeof play.durationMs === 'number' && play.durationMs > 0;
		case 'releaseId':
			return hasText(play.releaseId);
	}
}

const ALL_MERGEABLE_FIELDS: readonly MergeableFieldKey[] = [
	'albumName',
	'albumArtist',
	'recordingMbid',
	'trackMbId',
	'artistMbidsJson',
	'isrc',
	'originUrl',
	'durationMs',
	'releaseId'
];

/**
 * Returns the list of blank/missing metadata fields on `keeper` that can be filled
 * from `donors` (the deleted plays in the same cluster), along with which donor
 * provides each field (preferring richer donors first, then earlier timestamps).
 */
export function getMergePlanForCluster(
	keeper: DuplicatePlayDto,
	donors: DuplicatePlayDto[]
): {
	fields: MergeableFieldKey[];
	byDonorId: Record<string, MergeableFieldKey[]>;
} {
	const sortedDonors = [...donors].sort((a, b) => {
		if (b.metadataScore !== a.metadataScore) return b.metadataScore - a.metadataScore;
		if (a.listenedAtMs !== b.listenedAtMs) return a.listenedAtMs - b.listenedAtMs;
		return a.id.localeCompare(b.id);
	});

	const fields: MergeableFieldKey[] = [];
	const byDonorId: Record<string, MergeableFieldKey[]> = {};

	for (const key of ALL_MERGEABLE_FIELDS) {
		if (isPlayFieldPopulated(keeper, key)) continue;
		const provider = sortedDonors.find((donor) => isPlayFieldPopulated(donor, key));
		if (!provider) continue;
		fields.push(key);
		if (!byDonorId[provider.id]) {
			byDonorId[provider.id] = [];
		}
		byDonorId[provider.id].push(key);
	}

	return { fields, byDonorId };
}

export function formatDurationSpan(spanMs: number): string {
	const totalSeconds = Math.max(0, Math.round(spanMs / 1000));
	if (totalSeconds < 60) {
		return `${totalSeconds}s apart`;
	}
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (seconds === 0) {
		return `${minutes}m apart`;
	}
	return `${minutes}m ${seconds}s apart`;
}

/**
 * Splits a list of cluster cleanup instructions into sequential batches where each
 * batch deletes at most `maxDeletesPerBatch` (default 200) scrobbles.
 */
export function chunkMergeCleanClusters(
	clusters: MergeCleanClusterInput[],
	maxDeletesPerBatch = MAX_DUPLICATE_DELETE_BATCH
): MergeCleanClusterInput[][] {
	const cap = Math.max(1, Math.min(MAX_DUPLICATE_DELETE_BATCH, Math.floor(maxDeletesPerBatch)));
	const batches: MergeCleanClusterInput[][] = [];
	let currentBatch: MergeCleanClusterInput[] = [];
	let currentCount = 0;

	for (const cluster of clusters) {
		const uniqueDeletes = [
			...new Set(cluster.delete_ids.filter((id) => id && id !== cluster.keep_id))
		];
		if (uniqueDeletes.length === 0) continue;

		let offset = 0;
		while (offset < uniqueDeletes.length) {
			const remainingInBatch = cap - currentCount;
			if (remainingInBatch <= 0) {
				batches.push(currentBatch);
				currentBatch = [];
				currentCount = 0;
			}
			const take = Math.min(cap - currentCount, uniqueDeletes.length - offset);
			const slice = uniqueDeletes.slice(offset, offset + take);
			currentBatch.push({
				keep_id: cluster.keep_id,
				delete_ids: slice
			});
			currentCount += slice.length;
			offset += take;
		}
	}

	if (currentBatch.length > 0) {
		batches.push(currentBatch);
	}

	return batches;
}
