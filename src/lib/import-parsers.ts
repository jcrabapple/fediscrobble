export type DetectedImportFormat =
	'lastfm-csv' | 'listenbrainz' | 'spotify' | 'panoscrobbler' | 'maloja' | 'fediscrobble-portable';

export type ImportFormat = 'auto' | DetectedImportFormat;

export interface NormalizedListen {
	artistName: string;
	trackName: string;
	albumName: string;
	listenedAt: string;
	albumArtist?: string | null;
	durationMs?: number | null;
	releaseMbid?: string | null;
	recordingMbid?: string | null;
	trackMbId?: string | null;
	artistMbids?: string[] | null;
	isrc?: string | null;
	originUrl?: string | null;
	mediaPlayer?: string | null;
	visibility?: 'public' | 'unlisted' | 'followers' | null;
}

export interface ValidationIssue {
	row: number;
	reason: string;
	fileName?: string;
}

export interface ParseArchiveResult {
	format: DetectedImportFormat;
	listens: NormalizedListen[];
	skipped: number;
	issues: ValidationIssue[];
}

export const DEFAULT_IMPORT_BATCH_SIZE = 500;
export const MAX_IMPORT_BATCH_SIZE = 1000;
export const DEFAULT_IMPORT_BATCH_MAX_BYTES = 768 * 1024; // 768 KB (safely under 1 MB limit)
export const MAX_VALIDATION_ISSUES = 50;

export const IMPORT_FORMAT_LABELS: Record<DetectedImportFormat, string> = {
	'lastfm-csv': 'Last.fm CSV',
	listenbrainz: 'ListenBrainz JSON / JSONL',
	spotify: 'Spotify Streaming History JSON',
	panoscrobbler: 'PanoScrobbler JSON / JSONL',
	maloja: 'Maloja JSON',
	'fediscrobble-portable': 'FediScrobble Takeout JSON'
};

export function parseCsvRows(input: string): string[][] {
	const text = input.replace(/^\uFEFF/, '');
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let inQuotes = false;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inQuotes) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i += 1;
				} else {
					inQuotes = false;
				}
			} else {
				field += ch;
			}
		} else if (ch === '"') {
			inQuotes = true;
		} else if (ch === ',') {
			row.push(field);
			field = '';
		} else if (ch === '\r') {
			if (text[i + 1] === '\n') i += 1;
			row.push(field);
			if (row.some((cell) => cell.trim() !== '')) {
				rows.push(row);
			}
			row = [];
			field = '';
		} else if (ch === '\n') {
			row.push(field);
			if (row.some((cell) => cell.trim() !== '')) {
				rows.push(row);
			}
			row = [];
			field = '';
		} else {
			field += ch;
		}
	}

	row.push(field);
	if (row.some((cell) => cell.trim() !== '')) {
		rows.push(row);
	}

	return rows;
}

export function parseImportTimestamp(raw: string | number | undefined | null): Date | null {
	if (raw === undefined || raw === null) return null;

	if (typeof raw === 'number') {
		if (!Number.isFinite(raw) || raw <= 0) return null;
		const ms = raw < 1e12 ? raw * 1000 : raw;
		const d = new Date(ms);
		return Number.isNaN(d.getTime()) ? null : d;
	}

	const trimmed = String(raw).trim();
	if (!trimmed) return null;

	// Unix timestamp in seconds or milliseconds
	if (/^\d{9,13}$/.test(trimmed)) {
		const num = Number(trimmed);
		const ms = trimmed.length <= 10 ? num * 1000 : num;
		const d = new Date(ms);
		return Number.isNaN(d.getTime()) ? null : d;
	}

	// Spotify Account Data format: "YYYY-MM-DD HH:mm" (UTC)
	if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) {
		const iso = trimmed.replace(/\s+/, 'T') + 'Z';
		const d = new Date(iso);
		if (!Number.isNaN(d.getTime())) return d;
	}

	// Last.fm UTC string e.g. "08 Dec 2026 14:30" -> treat as UTC if no timezone
	const hasTz = /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(trimmed);
	const parsed = new Date(hasTz ? trimmed : `${trimmed} UTC`);
	if (!Number.isNaN(parsed.getTime())) {
		return parsed;
	}
	const fallback = new Date(trimmed);
	return Number.isNaN(fallback.getTime()) ? null : fallback;
}

function recordIssue(
	issues: ValidationIssue[],
	row: number,
	reason: string,
	fileName?: string
): void {
	if (issues.length < MAX_VALIDATION_ISSUES) {
		issues.push(fileName ? { row, reason, fileName } : { row, reason });
	}
}

function cleanOptionalString(val: unknown): string | null {
	if (typeof val !== 'string') return null;
	const trimmed = val.trim();
	return trimmed ? trimmed : null;
}

function cleanDurationMs(val: unknown, isSeconds = false): number | null {
	if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
		return null;
	}
	return isSeconds ? Math.round(val * 1000) : Math.round(val);
}

function parseJsonLines(
	text: string,
	issues: ValidationIssue[],
	fileName?: string
): { items: Array<{ row: number; value: Record<string, unknown> }>; skipped: number } {
	const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
	const items: Array<{ row: number; value: Record<string, unknown> }> = [];
	let skipped = 0;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		if (!line) continue;
		try {
			const parsed = JSON.parse(line) as unknown;
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				items.push({ row: i + 1, value: parsed as Record<string, unknown> });
			} else {
				skipped += 1;
				recordIssue(issues, i + 1, 'Expected a JSON object on this line', fileName);
			}
		} catch {
			skipped += 1;
			recordIssue(issues, i + 1, 'Malformed JSON line', fileName);
		}
	}

	return { items, skipped };
}

export function parseLastFmCsvDetailed(csvText: string, fileName?: string): ParseArchiveResult {
	const rows = parseCsvRows(csvText);
	const issues: ValidationIssue[] = [];
	if (rows.length === 0) {
		return { format: 'lastfm-csv', listens: [], skipped: 0, issues };
	}

	const firstRowLower = rows[0].map((c) => c.trim().toLowerCase());
	const headerTokens = new Set([
		'artist',
		'artist_name',
		'album',
		'release',
		'release_name',
		'track',
		'track_name',
		'title',
		'song',
		'uts',
		'timestamp',
		'utc_time',
		'date',
		'listened_at',
		'datetime',
		'album_mbid',
		'release_mbid',
		'track_mbid',
		'recording_mbid',
		'album_artist',
		'duration',
		'duration_ms',
		'isrc',
		'visibility'
	]);
	const headerMatchCount = firstRowLower.filter((col) => headerTokens.has(col)).length;
	const hasHeader = headerMatchCount >= 2;

	let artistIdx = 0;
	let albumIdx = 1;
	let trackIdx = 2;
	let dateIdx = 3;
	let utsIdx = -1;
	let releaseMbidIdx = -1;
	let recordingMbidIdx = -1;
	let trackMbidIdx = -1;
	let albumArtistIdx = -1;
	let durationSecIdx = -1;
	let durationMsIdx = -1;
	let isrcIdx = -1;
	let visibilityIdx = -1;

	if (hasHeader) {
		artistIdx = firstRowLower.findIndex((h) => h === 'artist' || h === 'artist_name');
		albumIdx = firstRowLower.findIndex(
			(h) => h === 'album' || h === 'release' || h === 'release_name'
		);
		trackIdx = firstRowLower.findIndex(
			(h) => h === 'track' || h === 'track_name' || h === 'title' || h === 'song'
		);
		utsIdx = firstRowLower.findIndex((h) => h === 'uts' || h === 'timestamp');
		dateIdx = firstRowLower.findIndex(
			(h) => h === 'utc_time' || h === 'date' || h === 'listened_at' || h === 'datetime'
		);
		releaseMbidIdx = firstRowLower.findIndex((h) => h === 'album_mbid' || h === 'release_mbid');
		recordingMbidIdx = firstRowLower.findIndex((h) => h === 'recording_mbid');
		trackMbidIdx = firstRowLower.findIndex((h) => h === 'track_mbid');
		albumArtistIdx = firstRowLower.findIndex((h) => h === 'album_artist');
		durationSecIdx = firstRowLower.findIndex((h) => h === 'duration');
		durationMsIdx = firstRowLower.findIndex((h) => h === 'duration_ms');
		isrcIdx = firstRowLower.findIndex((h) => h === 'isrc');
		visibilityIdx = firstRowLower.findIndex((h) => h === 'visibility');
	}

	const startIndex = hasHeader ? 1 : 0;
	const listens: NormalizedListen[] = [];
	let skipped = 0;

	for (let i = startIndex; i < rows.length; i++) {
		const rowNum = i + 1;
		const cols = rows[i];
		const artistName = (artistIdx >= 0 ? cols[artistIdx] : '')?.trim() || '';
		const trackName = (trackIdx >= 0 ? cols[trackIdx] : '')?.trim() || '';
		const albumName = (albumIdx >= 0 ? cols[albumIdx] : '')?.trim() || '';

		if (!artistName || !trackName) {
			skipped += 1;
			recordIssue(
				issues,
				rowNum,
				!artistName ? 'Missing artist name' : 'Missing track name',
				fileName
			);
			continue;
		}

		const rawTime =
			(utsIdx >= 0 && cols[utsIdx]?.trim() ? cols[utsIdx] : undefined) ??
			(dateIdx >= 0 ? cols[dateIdx] : undefined);
		const listenedAt = parseImportTimestamp(rawTime);
		if (!listenedAt) {
			skipped += 1;
			recordIssue(issues, rowNum, 'Missing or invalid timestamp', fileName);
			continue;
		}

		const releaseMbid =
			releaseMbidIdx >= 0 && cols[releaseMbidIdx]?.trim() ? cols[releaseMbidIdx].trim() : null;
		const trackMbId =
			trackMbidIdx >= 0 && cols[trackMbidIdx]?.trim() ? cols[trackMbidIdx].trim() : null;
		const recordingMbid =
			recordingMbidIdx >= 0 && cols[recordingMbidIdx]?.trim()
				? cols[recordingMbidIdx].trim()
				: trackMbId;
		const albumArtist =
			albumArtistIdx >= 0 && cols[albumArtistIdx]?.trim() ? cols[albumArtistIdx].trim() : null;
		const rawDurMs = durationMsIdx >= 0 ? cols[durationMsIdx]?.trim() : '';
		const rawDurSec = durationSecIdx >= 0 ? cols[durationSecIdx]?.trim() : '';
		const durationMs =
			(rawDurMs ? cleanDurationMs(Number(rawDurMs), false) : null) ??
			(rawDurSec ? cleanDurationMs(Number(rawDurSec), true) : null);
		const isrc = isrcIdx >= 0 && cols[isrcIdx]?.trim() ? cols[isrcIdx].trim() : null;
		const rawVis = visibilityIdx >= 0 ? (cols[visibilityIdx]?.trim().toLowerCase() ?? '') : '';
		const visibility: 'public' | 'unlisted' | 'followers' | null =
			rawVis === 'public' || rawVis === 'unlisted' || rawVis === 'followers' ? rawVis : null;

		listens.push({
			artistName,
			albumName,
			trackName,
			listenedAt: listenedAt.toISOString(),
			...(albumArtist ? { albumArtist } : {}),
			...(durationMs !== null ? { durationMs } : {}),
			releaseMbid,
			recordingMbid,
			...(trackMbId ? { trackMbId } : {}),
			...(isrc ? { isrc } : {}),
			...(visibility ? { visibility } : {})
		});
	}

	return { format: 'lastfm-csv', listens, skipped, issues };
}

function extractListenBrainzItems(
	text: string,
	issues: ValidationIssue[],
	fileName?: string
): { items: Array<{ row: number; value: Record<string, unknown> }>; skipped: number } {
	const trimmed = text.replace(/^\uFEFF/, '').trim();
	if (!trimmed) return { items: [], skipped: 0 };

	try {
		const parsed = JSON.parse(trimmed) as unknown;
		let rawList: unknown[] | null = null;
		if (Array.isArray(parsed)) {
			rawList = parsed;
		} else if (parsed && typeof parsed === 'object') {
			const obj = parsed as Record<string, unknown>;
			if (Array.isArray(obj.listens)) {
				rawList = obj.listens;
			} else if (
				obj.payload &&
				typeof obj.payload === 'object' &&
				Array.isArray((obj.payload as Record<string, unknown>).listens)
			) {
				rawList = (obj.payload as Record<string, unknown>).listens as unknown[];
			} else if (obj.track_metadata && typeof obj.track_metadata === 'object') {
				rawList = [obj];
			}
		}

		if (rawList) {
			const items: Array<{ row: number; value: Record<string, unknown> }> = [];
			let skipped = 0;
			for (let i = 0; i < rawList.length; i++) {
				const entry = rawList[i];
				if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
					items.push({ row: i + 1, value: entry as Record<string, unknown> });
				} else {
					skipped += 1;
					recordIssue(issues, i + 1, 'Expected a ListenBrainz listen object', fileName);
				}
			}
			return { items, skipped };
		}

		recordIssue(issues, 1, 'JSON document does not contain a ListenBrainz listens array', fileName);
		return { items: [], skipped: 1 };
	} catch {
		// Fall back to JSONL (newline-delimited JSON)
		return parseJsonLines(trimmed, issues, fileName);
	}
}

export function parseListenBrainzArchive(text: string, fileName?: string): ParseArchiveResult {
	const issues: ValidationIssue[] = [];
	const { items, skipped: parseSkipped } = extractListenBrainzItems(text, issues, fileName);
	const listens: NormalizedListen[] = [];
	let skipped = parseSkipped;

	for (const { row, value } of items) {
		const meta =
			value.track_metadata && typeof value.track_metadata === 'object'
				? (value.track_metadata as Record<string, unknown>)
				: null;
		if (!meta) {
			skipped += 1;
			recordIssue(issues, row, 'Missing track_metadata object', fileName);
			continue;
		}

		const artistName = cleanOptionalString(meta.artist_name) ?? '';
		const trackName = cleanOptionalString(meta.track_name) ?? '';
		const albumName = cleanOptionalString(meta.release_name) ?? '';

		if (!artistName || !trackName) {
			skipped += 1;
			recordIssue(
				issues,
				row,
				!artistName ? 'Missing track_metadata.artist_name' : 'Missing track_metadata.track_name',
				fileName
			);
			continue;
		}

		const listenedAt = parseImportTimestamp(
			(value.listened_at as string | number | undefined) ??
				(value.listened_at_iso as string | undefined)
		);
		if (!listenedAt) {
			skipped += 1;
			recordIssue(issues, row, 'Missing or invalid listened_at timestamp', fileName);
			continue;
		}

		const additional =
			meta.additional_info && typeof meta.additional_info === 'object'
				? (meta.additional_info as Record<string, unknown>)
				: null;
		const mbidMapping =
			meta.mbid_mapping && typeof meta.mbid_mapping === 'object'
				? (meta.mbid_mapping as Record<string, unknown>)
				: null;

		const durationMs =
			cleanDurationMs(additional?.duration_ms, false) ??
			cleanDurationMs(additional?.duration, true);
		const releaseMbid =
			cleanOptionalString(additional?.release_mbid) ??
			cleanOptionalString(mbidMapping?.release_mbid);
		const recordingMbid =
			cleanOptionalString(additional?.recording_mbid) ??
			cleanOptionalString(mbidMapping?.recording_mbid);

		const rawArtistMbids = Array.isArray(additional?.artist_mbids)
			? additional.artist_mbids
			: Array.isArray(mbidMapping?.artist_mbids)
				? mbidMapping.artist_mbids
				: null;
		const artistMbids = rawArtistMbids
			? rawArtistMbids
					.filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
					.map((v) => v.trim())
					.slice(0, 20)
			: null;
		const albumArtist =
			cleanOptionalString(meta.album_artist) ?? cleanOptionalString(additional?.album_artist);
		const trackMbId = cleanOptionalString(additional?.track_mbid);
		const isrc = cleanOptionalString(additional?.isrc);
		const originUrl = cleanOptionalString(additional?.origin_url);
		const mediaPlayer =
			cleanOptionalString(additional?.media_player) ??
			cleanOptionalString(additional?.music_service);

		listens.push({
			artistName,
			trackName,
			albumName,
			listenedAt: listenedAt.toISOString(),
			...(albumArtist ? { albumArtist } : {}),
			durationMs,
			releaseMbid,
			recordingMbid,
			...(trackMbId ? { trackMbId } : {}),
			...(artistMbids && artistMbids.length > 0 ? { artistMbids } : {}),
			...(isrc ? { isrc } : {}),
			...(originUrl ? { originUrl } : {}),
			...(mediaPlayer ? { mediaPlayer } : {})
		});
	}

	return { format: 'listenbrainz', listens, skipped, issues };
}

export function parseSpotifyArchive(text: string, fileName?: string): ParseArchiveResult {
	const issues: ValidationIssue[] = [];
	const trimmed = text.replace(/^\uFEFF/, '').trim();
	if (!trimmed) {
		return { format: 'spotify', listens: [], skipped: 0, issues };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed) as unknown;
	} catch {
		recordIssue(issues, 1, 'Invalid JSON in Spotify streaming history file', fileName);
		return { format: 'spotify', listens: [], skipped: 1, issues };
	}

	if (!Array.isArray(parsed)) {
		recordIssue(issues, 1, 'Expected a JSON array of Spotify streaming history items', fileName);
		return { format: 'spotify', listens: [], skipped: 1, issues };
	}

	const listens: NormalizedListen[] = [];
	let skipped = 0;

	for (let i = 0; i < parsed.length; i++) {
		const rowNum = i + 1;
		const raw: unknown = parsed[i];
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
			skipped += 1;
			recordIssue(issues, rowNum, 'Expected a JSON object', fileName);
			continue;
		}

		const item = raw as Record<string, unknown>;
		const isExtended =
			'ts' in item ||
			'master_metadata_track_name' in item ||
			'master_metadata_album_artist_name' in item;

		if (isExtended) {
			const trackName = cleanOptionalString(item.master_metadata_track_name);
			const artistName = cleanOptionalString(item.master_metadata_album_artist_name);
			const albumName = cleanOptionalString(item.master_metadata_album_album_name) ?? '';

			if (!trackName || !artistName) {
				skipped += 1;
				const isNonMusic = Boolean(
					item.episode_name ||
					item.episode_show_name ||
					item.audiobook_title ||
					item.audiobook_chapter_title
				);
				recordIssue(
					issues,
					rowNum,
					isNonMusic
						? 'Skipped non-music entry (podcast/audiobook)'
						: 'Missing track or artist name',
					fileName
				);
				continue;
			}

			const listenedAt = parseImportTimestamp(item.ts as string | number | undefined);
			if (!listenedAt) {
				skipped += 1;
				recordIssue(issues, rowNum, 'Missing or invalid ts timestamp', fileName);
				continue;
			}

			if (
				typeof item.ms_played === 'number' &&
				Number.isFinite(item.ms_played) &&
				item.ms_played < 30_000
			) {
				skipped += 1;
				recordIssue(issues, rowNum, 'Skipped short play (< 30s)', fileName);
				continue;
			}
			listens.push({
				artistName,
				trackName,
				albumName,
				listenedAt: listenedAt.toISOString(),
				durationMs: null,
				releaseMbid: null,
				recordingMbid: null
			});
		} else {
			// Spotify Account Data format: { endTime, artistName, trackName, msPlayed }
			const artistName = cleanOptionalString(item.artistName) ?? '';
			const trackName = cleanOptionalString(item.trackName) ?? '';
			if (!artistName || !trackName) {
				skipped += 1;
				recordIssue(issues, rowNum, 'Missing artistName or trackName', fileName);
				continue;
			}
			const listenedAt = parseImportTimestamp(item.endTime as string | number | undefined);
			if (!listenedAt) {
				skipped += 1;
				recordIssue(issues, rowNum, 'Missing or invalid endTime timestamp', fileName);
				continue;
			}
			if (
				typeof item.msPlayed === 'number' &&
				Number.isFinite(item.msPlayed) &&
				item.msPlayed < 30_000
			) {
				skipped += 1;
				recordIssue(issues, rowNum, 'Skipped short play (< 30s)', fileName);
				continue;
			}
			listens.push({
				artistName,
				trackName,
				albumName: '',
				listenedAt: listenedAt.toISOString(),
				durationMs: null,
				releaseMbid: null,
				recordingMbid: null
			});
		}
	}

	return { format: 'spotify', listens, skipped, issues };
}

export function parsePanoScrobblerArchive(text: string, fileName?: string): ParseArchiveResult {
	const issues: ValidationIssue[] = [];
	const trimmed = text.replace(/^\uFEFF/, '').trim();
	if (!trimmed) {
		return { format: 'panoscrobbler', listens: [], skipped: 0, issues };
	}

	let items: Array<{ row: number; value: Record<string, unknown> }> = [];
	let skipped = 0;

	try {
		const parsed = JSON.parse(trimmed) as unknown;
		let rawList: unknown[] | null = null;
		if (Array.isArray(parsed)) {
			rawList = parsed;
		} else if (parsed && typeof parsed === 'object') {
			const obj = parsed as Record<string, unknown>;
			if (Array.isArray(obj.scrobbles)) {
				rawList = obj.scrobbles;
			} else if ('artist' in obj && 'track' in obj) {
				rawList = [obj];
			}
		}

		if (rawList) {
			for (let i = 0; i < rawList.length; i++) {
				const entry = rawList[i];
				if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
					items.push({ row: i + 1, value: entry as Record<string, unknown> });
				} else {
					skipped += 1;
					recordIssue(issues, i + 1, 'Expected a PanoScrobbler scrobble object', fileName);
				}
			}
		} else {
			skipped += 1;
			recordIssue(issues, 1, 'Unrecognized PanoScrobbler JSON structure', fileName);
		}
	} catch {
		const lineResult = parseJsonLines(trimmed, issues, fileName);
		items = lineResult.items;
		skipped = lineResult.skipped;
	}

	const listens: NormalizedListen[] = [];
	for (const { row, value } of items) {
		const artistName =
			cleanOptionalString(value.artist) ?? cleanOptionalString(value.album_artist) ?? '';
		const trackName = cleanOptionalString(value.track) ?? '';
		const albumName = cleanOptionalString(value.album) ?? '';

		if (!artistName || !trackName) {
			skipped += 1;
			recordIssue(
				issues,
				row,
				!artistName ? 'Missing artist field' : 'Missing track field',
				fileName
			);
			continue;
		}

		const listenedAt = parseImportTimestamp(
			(value.time as string | number | undefined) ??
				(value.timestamp as string | number | undefined) ??
				(value.time_human as string | undefined)
		);
		if (!listenedAt) {
			skipped += 1;
			recordIssue(issues, row, 'Missing or invalid time timestamp', fileName);
			continue;
		}

		const durationMs =
			cleanDurationMs(value.duration_ms, false) ?? cleanDurationMs(value.duration, false);

		listens.push({
			artistName,
			trackName,
			albumName,
			listenedAt: listenedAt.toISOString(),
			durationMs,
			releaseMbid: null,
			recordingMbid: null
		});
	}

	return { format: 'panoscrobbler', listens, skipped, issues };
}

export function parseMalojaArchive(text: string, fileName?: string): ParseArchiveResult {
	const issues: ValidationIssue[] = [];
	const trimmed = text.replace(/^\uFEFF/, '').trim();
	if (!trimmed) {
		return { format: 'maloja', listens: [], skipped: 0, issues };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed) as unknown;
	} catch {
		recordIssue(issues, 1, 'Invalid JSON in Maloja export file', fileName);
		return { format: 'maloja', listens: [], skipped: 1, issues };
	}

	let rawList: unknown[] | null = null;
	if (Array.isArray(parsed)) {
		rawList = parsed;
	} else if (parsed && typeof parsed === 'object') {
		const obj = parsed as Record<string, unknown>;
		if (Array.isArray(obj.scrobbles)) {
			rawList = obj.scrobbles;
		}
	}

	if (!rawList) {
		recordIssue(issues, 1, 'Expected a Maloja export containing a scrobbles array', fileName);
		return { format: 'maloja', listens: [], skipped: 1, issues };
	}

	const listens: NormalizedListen[] = [];
	let skipped = 0;

	for (let i = 0; i < rawList.length; i++) {
		const rowNum = i + 1;
		const raw = rawList[i];
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
			skipped += 1;
			recordIssue(issues, rowNum, 'Expected a Maloja scrobble object', fileName);
			continue;
		}

		const entry = raw as Record<string, unknown>;
		const trackObj =
			entry.track && typeof entry.track === 'object' && !Array.isArray(entry.track)
				? (entry.track as Record<string, unknown>)
				: null;
		if (!trackObj) {
			skipped += 1;
			recordIssue(issues, rowNum, 'Missing track object', fileName);
			continue;
		}

		let artistName = '';
		if (Array.isArray(trackObj.artists)) {
			const artists = trackObj.artists
				.map((a) => (typeof a === 'string' ? a.trim() : ''))
				.filter(Boolean);
			artistName = artists.join(', ');
		} else if (typeof trackObj.artist === 'string') {
			artistName = trackObj.artist.trim();
		}

		const trackName = cleanOptionalString(trackObj.title) ?? '';
		let albumName = '';
		if (typeof trackObj.album === 'string') {
			albumName = trackObj.album.trim();
		} else if (trackObj.album && typeof trackObj.album === 'object') {
			const albumObj = trackObj.album as Record<string, unknown>;
			albumName =
				cleanOptionalString(albumObj.albumtitle) ?? cleanOptionalString(albumObj.name) ?? '';
		}

		if (!artistName || !trackName) {
			skipped += 1;
			recordIssue(
				issues,
				rowNum,
				!artistName ? 'Missing track.artists' : 'Missing track.title',
				fileName
			);
			continue;
		}

		const listenedAt = parseImportTimestamp(entry.time as string | number | undefined);
		if (!listenedAt) {
			skipped += 1;
			recordIssue(issues, rowNum, 'Missing or invalid time timestamp', fileName);
			continue;
		}

		const durationMs =
			cleanDurationMs(entry.duration, true) ?? cleanDurationMs(trackObj.length, true);

		listens.push({
			artistName,
			trackName,
			albumName,
			listenedAt: listenedAt.toISOString(),
			durationMs,
			releaseMbid: null,
			recordingMbid: null
		});
	}

	return { format: 'maloja', listens, skipped, issues };
}

export function parseFediScrobblePortableArchive(
	text: string,
	fileName?: string
): ParseArchiveResult {
	const issues: ValidationIssue[] = [];
	const trimmed = text.replace(/^\uFEFF/, '').trim();
	if (!trimmed) {
		return { format: 'fediscrobble-portable', listens: [], skipped: 0, issues };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed) as unknown;
	} catch {
		recordIssue(issues, 1, 'Invalid JSON in FediScrobble takeout archive', fileName);
		return { format: 'fediscrobble-portable', listens: [], skipped: 1, issues };
	}

	if (
		!parsed ||
		typeof parsed !== 'object' ||
		Array.isArray(parsed) ||
		!Array.isArray((parsed as Record<string, unknown>).scrobbles)
	) {
		recordIssue(
			issues,
			1,
			'Expected a FediScrobble portable JSON object containing a scrobbles array',
			fileName
		);
		return { format: 'fediscrobble-portable', listens: [], skipped: 1, issues };
	}

	const rawScrobbles = (parsed as Record<string, unknown>).scrobbles as unknown[];
	const listens: NormalizedListen[] = [];
	let skipped = 0;

	for (let i = 0; i < rawScrobbles.length; i++) {
		const rowNum = i + 1;
		const raw = rawScrobbles[i];
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
			skipped += 1;
			recordIssue(issues, rowNum, 'Expected a scrobble object', fileName);
			continue;
		}
		const item = raw as Record<string, unknown>;
		const artistName = cleanOptionalString(item.artist) ?? '';
		const trackName = cleanOptionalString(item.track) ?? '';
		const albumName = cleanOptionalString(item.album) ?? '';

		if (!artistName || !trackName) {
			skipped += 1;
			recordIssue(
				issues,
				rowNum,
				!artistName ? 'Missing artist name' : 'Missing track name',
				fileName
			);
			continue;
		}

		const listenedAt = parseImportTimestamp(
			(item.listened_at as string | number | undefined) ?? (item.uts as string | number | undefined)
		);
		if (!listenedAt) {
			skipped += 1;
			recordIssue(issues, rowNum, 'Missing or invalid listened_at timestamp', fileName);
			continue;
		}

		const mb =
			item.musicbrainz && typeof item.musicbrainz === 'object'
				? (item.musicbrainz as Record<string, unknown>)
				: null;

		const artistMbids = Array.isArray(mb?.artist_mbids)
			? mb.artist_mbids
					.filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
					.map((v) => v.trim())
					.slice(0, 20)
			: null;
		const albumArtist = cleanOptionalString(item.album_artist);
		const trackMbId = cleanOptionalString(mb?.track_mbid) ?? cleanOptionalString(item.track_mbid);
		const isrc = cleanOptionalString(item.isrc);
		const originUrl = cleanOptionalString(item.origin_url);
		const mediaPlayer = cleanOptionalString(item.media_player);
		const rawVis = cleanOptionalString(item.visibility)?.toLowerCase() ?? '';
		const visibility: 'public' | 'unlisted' | 'followers' | null =
			rawVis === 'public' || rawVis === 'unlisted' || rawVis === 'followers' ? rawVis : null;

		listens.push({
			artistName,
			trackName,
			albumName,
			listenedAt: listenedAt.toISOString(),
			...(albumArtist ? { albumArtist } : {}),
			durationMs: cleanDurationMs(item.duration_ms, false),
			releaseMbid: cleanOptionalString(mb?.release_mbid) ?? cleanOptionalString(item.release_mbid),
			recordingMbid:
				cleanOptionalString(mb?.recording_mbid) ?? cleanOptionalString(item.recording_mbid),
			...(trackMbId ? { trackMbId } : {}),
			...(artistMbids && artistMbids.length > 0 ? { artistMbids } : {}),
			...(isrc ? { isrc } : {}),
			...(originUrl ? { originUrl } : {}),
			...(mediaPlayer ? { mediaPlayer } : {}),
			...(visibility ? { visibility } : {})
		});
	}

	return { format: 'fediscrobble-portable', listens, skipped, issues };
}

function detectFromSampleObject(obj: Record<string, unknown>): DetectedImportFormat | null {
	if ('track_metadata' in obj && typeof obj.track_metadata === 'object') {
		return 'listenbrainz';
	}
	if (
		'master_metadata_track_name' in obj ||
		'master_metadata_album_artist_name' in obj ||
		('ts' in obj && 'ms_played' in obj) ||
		('endTime' in obj && 'msPlayed' in obj)
	) {
		return 'spotify';
	}
	if (obj.track && typeof obj.track === 'object' && !Array.isArray(obj.track)) {
		return 'maloja';
	}
	if ('artist' in obj && 'track' in obj && ('time' in obj || 'time_human' in obj)) {
		return 'panoscrobbler';
	}
	return null;
}

export function detectImportFormat(text: string, fileName?: string): DetectedImportFormat {
	const trimmed = text.replace(/^\uFEFF/, '').trim();
	const lowerName = (fileName ?? '').toLowerCase();

	if (!trimmed) {
		return lowerName.endsWith('.csv') ? 'lastfm-csv' : 'listenbrainz';
	}

	if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (Array.isArray(parsed)) {
				for (const item of parsed.slice(0, 20)) {
					if (item && typeof item === 'object' && !Array.isArray(item)) {
						const detected = detectFromSampleObject(item as Record<string, unknown>);
						if (detected) return detected;
					}
				}
				return 'spotify';
			}
			if (parsed && typeof parsed === 'object') {
				const obj = parsed as Record<string, unknown>;
				if (obj.format === 'fediscrobble-portable' && Array.isArray(obj.scrobbles)) {
					return 'fediscrobble-portable';
				}
				if (
					obj.format === 'listenbrainz' ||
					Array.isArray(obj.listens) ||
					(obj.payload &&
						typeof obj.payload === 'object' &&
						Array.isArray((obj.payload as Record<string, unknown>).listens))
				) {
					return 'listenbrainz';
				}
				if ('maloja' in obj) {
					return 'maloja';
				}
				if (Array.isArray(obj.scrobbles)) {
					const first = obj.scrobbles.find(
						(entry): entry is Record<string, unknown> =>
							Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry)
					);
					if (first) {
						const detected = detectFromSampleObject(first);
						if (detected) return detected;
					}
					return 'maloja';
				}
				const single = detectFromSampleObject(obj);
				if (single) return single;
			}
		} catch {
			// Likely JSONL (newline-delimited JSON)
			const lines = trimmed.split(/\r?\n/);
			for (const line of lines.slice(0, 20)) {
				const cleanLine = line.trim();
				if (!cleanLine) continue;
				try {
					const obj = JSON.parse(cleanLine) as unknown;
					if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
						const detected = detectFromSampleObject(obj as Record<string, unknown>);
						if (detected) return detected;
					}
				} catch {
					// continue scanning
				}
			}
		}
	}

	if (lowerName.endsWith('.jsonl') || lowerName.endsWith('.listens')) {
		return 'listenbrainz';
	}

	return 'lastfm-csv';
}

export function parseImportArchive(
	text: string,
	format: ImportFormat = 'auto',
	fileName?: string
): ParseArchiveResult {
	const resolved = format === 'auto' ? detectImportFormat(text, fileName) : format;
	switch (resolved) {
		case 'listenbrainz':
			return parseListenBrainzArchive(text, fileName);
		case 'spotify':
			return parseSpotifyArchive(text, fileName);
		case 'panoscrobbler':
			return parsePanoScrobblerArchive(text, fileName);
		case 'maloja':
			return parseMalojaArchive(text, fileName);
		case 'fediscrobble-portable':
			return parseFediScrobblePortableArchive(text, fileName);
		case 'lastfm-csv':
		default:
			return parseLastFmCsvDetailed(text, fileName);
	}
}

export function buildImportBatches(
	listens: NormalizedListen[],
	opts?: { maxItems?: number; maxBytes?: number }
): NormalizedListen[][] {
	if (listens.length === 0) return [];

	const maxItems = Math.max(
		1,
		Math.min(MAX_IMPORT_BATCH_SIZE, Math.floor(opts?.maxItems ?? DEFAULT_IMPORT_BATCH_SIZE))
	);
	const maxBytes = Math.max(
		4096,
		Math.min(1024 * 1024 - 4096, Math.floor(opts?.maxBytes ?? DEFAULT_IMPORT_BATCH_MAX_BYTES))
	);
	const encoder = new TextEncoder();
	const envelopeOverhead = 256;

	const batches: NormalizedListen[][] = [];
	let current: NormalizedListen[] = [];
	let currentBytes = envelopeOverhead;

	for (const listen of listens) {
		const itemBytes = encoder.encode(JSON.stringify(listen)).length + 1;
		if (current.length > 0 && (current.length >= maxItems || currentBytes + itemBytes > maxBytes)) {
			batches.push(current);
			current = [];
			currentBytes = envelopeOverhead;
		}
		current.push(listen);
		currentBytes += itemBytes;
	}

	if (current.length > 0) {
		batches.push(current);
	}

	return batches;
}
