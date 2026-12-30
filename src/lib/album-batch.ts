export const DEFAULT_FALLBACK_DURATION_MS = 180_000;
export const MAX_ALBUM_BATCH_TRACKS = 100;
export const MAX_ALBUM_FUTURE_SKEW_MS = 5 * 60 * 1000;

export type AlbumAnchorMode = 'finished_now' | 'started_at' | 'finished_at';

export interface AlbumArtistCredit {
	name: string;
	mbid: string | null;
}

export interface AlbumTrackItem {
	id: string;
	discPosition: number;
	position: number;
	number: string;
	title: string;
	artist: string;
	artists: AlbumArtistCredit[];
	durationMs: number | null;
	recordingMbid: string | null;
	trackMbid: string | null;
	isrc: string | null;
}

export interface AlbumMediumGroup {
	position: number;
	format: string | null;
	title: string | null;
	trackCount: number;
	tracks: AlbumTrackItem[];
}

export interface AlbumEditionOption {
	mbid: string;
	title: string;
	date: string | null;
	country: string | null;
	track_count: number | null;
	cover_url: string | null;
	format?: string | null;
}

export interface AlbumBatchTrackPayload {
	trackName: string;
	artistName: string;
	albumName: string;
	albumArtist?: string;
	listenedAtMs: number;
	durationMs: number | null;
	releaseMbid: string | null;
	recordingMbid: string | null;
	trackMbId: string | null;
	artistMbids: AlbumArtistCredit[];
	isrc: string | null;
}

export type ParsedAlbumInput =
	| { kind: 'empty' }
	| { kind: 'url'; entityType: 'release' | 'release-group'; mbid: string; url: string }
	| { kind: 'unsupported_url'; entityType: 'recording' | 'artist' }
	| { kind: 'uuid'; mbid: string }
	| { kind: 'search'; query: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MB_URL_RE =
	/^https:\/\/(?:www\.)?musicbrainz\.org\/(recording|release|release-group|artist)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#].*)?$/i;

export function parseAlbumInput(raw: string): ParsedAlbumInput {
	const trimmed = raw.trim();
	if (!trimmed) return { kind: 'empty' };

	const urlMatch = MB_URL_RE.exec(trimmed);
	if (urlMatch) {
		const entityType = urlMatch[1].toLowerCase();
		const mbid = urlMatch[2].toLowerCase();
		if (entityType === 'release' || entityType === 'release-group') {
			return { kind: 'url', entityType, mbid, url: trimmed };
		}
		return { kind: 'unsupported_url', entityType: entityType as 'recording' | 'artist' };
	}

	if (UUID_RE.test(trimmed)) {
		return { kind: 'uuid', mbid: trimmed.toLowerCase() };
	}

	return { kind: 'search', query: trimmed };
}

export function effectiveTrackDurationMs(durationMs: number | null | undefined): number {
	return typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
		? Math.round(durationMs)
		: DEFAULT_FALLBACK_DURATION_MS;
}

export interface StaggeredTimestampsResult {
	timestampsById: Record<string, number>;
	totalDurationMs: number;
	firstTimestampMs: number | null;
	lastTimestampMs: number | null;
	exceedsFutureLimit: boolean;
	error: string | null;
}

export function computeStaggeredTimestamps(
	checkedTracks: ReadonlyArray<{ id: string; durationMs: number | null }>,
	options: {
		anchorMode: AlbumAnchorMode;
		anchorMs: number | null;
		nowMs?: number;
	}
): StaggeredTimestampsResult {
	const nowMs = options.nowMs ?? Date.now();
	if (checkedTracks.length === 0) {
		return {
			timestampsById: {},
			totalDurationMs: 0,
			firstTimestampMs: null,
			lastTimestampMs: null,
			exceedsFutureLimit: false,
			error: null
		};
	}

	const durations = checkedTracks.map((t) => effectiveTrackDurationMs(t.durationMs));
	const totalDurationMs = durations.reduce((sum, d) => sum + d, 0);

	const effectiveAnchorMs =
		options.anchorMode === 'finished_now' ? nowMs : (options.anchorMs ?? nowMs);

	if (!Number.isFinite(effectiveAnchorMs)) {
		return {
			timestampsById: {},
			totalDurationMs,
			firstTimestampMs: null,
			lastTimestampMs: null,
			exceedsFutureLimit: false,
			error: 'Please enter a valid date and time.'
		};
	}

	const startMs =
		options.anchorMode === 'started_at' ? effectiveAnchorMs : effectiveAnchorMs - totalDurationMs;

	const timestampsById: Record<string, number> = {};
	let cursorMs = startMs;
	let firstTimestampMs: number | null = null;
	let lastTimestampMs: number | null = null;

	for (let i = 0; i < checkedTracks.length; i += 1) {
		const ts = Math.round(cursorMs);
		timestampsById[checkedTracks[i].id] = ts;
		if (firstTimestampMs === null) firstTimestampMs = ts;
		lastTimestampMs = ts;
		cursorMs += durations[i];
	}

	const futureLimitMs = nowMs + MAX_ALBUM_FUTURE_SKEW_MS;
	const exceedsFutureLimit =
		(lastTimestampMs !== null && lastTimestampMs > futureLimitMs) ||
		(options.anchorMode === 'finished_at' && effectiveAnchorMs > futureLimitMs);

	if (exceedsFutureLimit) {
		const error =
			options.anchorMode === 'started_at'
				? 'The final track would be logged more than 5 minutes in the future. Choose an earlier start time or switch to "Finished now".'
				: 'Selected finish time cannot be more than 5 minutes in the future. Choose an earlier time or switch to "Finished now".';
		return {
			timestampsById,
			totalDurationMs,
			firstTimestampMs,
			lastTimestampMs,
			exceedsFutureLimit: true,
			error
		};
	}

	if (firstTimestampMs !== null && firstTimestampMs < 0) {
		return {
			timestampsById,
			totalDurationMs,
			firstTimestampMs,
			lastTimestampMs,
			exceedsFutureLimit: false,
			error: 'Calculated track timestamps must be on or after 1970-01-01.'
		};
	}

	return {
		timestampsById,
		totalDurationMs,
		firstTimestampMs,
		lastTimestampMs,
		exceedsFutureLimit: false,
		error: null
	};
}

export function formatTrackDuration(durationMs: number | null): string {
	if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
		return '—';
	}
	const totalSeconds = Math.round(durationMs / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const mins = Math.floor((totalSeconds % 3600) / 60);
	const secs = totalSeconds % 60;
	if (hours > 0) {
		return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
	}
	return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatTotalDuration(totalMs: number): string {
	if (!Number.isFinite(totalMs) || totalMs <= 0) return '0:00';
	return formatTrackDuration(totalMs);
}

export function formatListenClockTime(timestampMs: number | undefined): string {
	if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) return '—';
	return new Date(timestampMs).toLocaleTimeString(undefined, {
		hour: 'numeric',
		minute: '2-digit'
	});
}

export function formatEditionLabel(edition: AlbumEditionOption): string {
	const parts: string[] = [];
	const year = edition.date?.match(/^(\d{4})/)?.[1] ?? edition.date;
	if (year) parts.push(year);
	if (edition.country) parts.push(edition.country);
	if (edition.format) parts.push(edition.format);
	if (typeof edition.track_count === 'number' && edition.track_count > 0) {
		parts.push(`${edition.track_count} ${edition.track_count === 1 ? 'track' : 'tracks'}`);
	}
	return parts.length > 0 ? parts.join(' · ') : edition.title;
}

export function formatAlbumBatchSummary(
	recorded: number,
	duplicates: number,
	albumName?: string
): string {
	if (recorded > 0 && duplicates > 0) {
		return `Logged ${recorded} ${recorded === 1 ? 'track' : 'tracks'} (${duplicates} ${duplicates === 1 ? 'duplicate' : 'duplicates'} skipped).`;
	}
	if (recorded > 0) {
		const albumSuffix = albumName?.trim() ? ` from ${albumName.trim()}` : '';
		return `Logged ${recorded} ${recorded === 1 ? 'track' : 'tracks'}${albumSuffix}.`;
	}
	if (duplicates > 0) {
		return `Skipped ${duplicates} duplicate ${duplicates === 1 ? 'track' : 'tracks'} (already logged recently).`;
	}
	return 'No tracks were logged.';
}
