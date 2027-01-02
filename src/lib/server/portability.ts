import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { db } from './db';
import {
	actors,
	apFollows,
	editRules,
	localAccounts,
	obsessions,
	releases,
	rotationItems,
	scrobbles,
	trackFeedback,
	userTags
} from './db/schema';
import { getPublicOrigin } from './federation';
import { parseAccountPrefs } from './scheduler';
import {
	recordScrobblesBatch,
	type ArtistMbidCredit,
	type ScrobbleInput,
	type ScrobbleVisibility
} from './scrobble';
import { assertPublicHttpUrl, readBoundedJson, readBoundedText, safePublicFetch } from './url';
import { parseCsvRows, parseImportTimestamp, parseLastFmCsvDetailed } from '#lib/import-parsers';

export { parseCsvRows };

export interface LastFmTrackEntry {
	artistName: string;
	albumName: string;
	trackName: string;
	listenedAt: Date;
	releaseMbid?: string | null;
	recordingMbid?: string | null;
}

export interface LastFmNowPlayingEntry {
	artistName: string;
	albumName: string;
	trackName: string;
	releaseMbid?: string | null;
	recordingMbid?: string | null;
}

export interface LastFmApiPageResult {
	entries: LastFmTrackEntry[];
	nowPlaying: LastFmNowPlayingEntry | null;
	page: number;
	totalPages: number;
	totalTracks: number;
	hasMore: boolean;
	invalid: number;
}

export class LastFmRateLimitError extends Error {
	readonly retryAfterSeconds: number;

	constructor(message: string, retryAfterSeconds = 5) {
		super(message);
		this.name = 'LastFmRateLimitError';
		this.retryAfterSeconds = retryAfterSeconds;
	}
}

export function parseLastFmCsv(csvText: string): LastFmTrackEntry[] {
	const parsed = parseLastFmCsvDetailed(csvText);
	return parsed.listens.map((listen) => ({
		artistName: listen.artistName,
		albumName: listen.albumName,
		trackName: listen.trackName,
		listenedAt: new Date(listen.listenedAt),
		releaseMbid: listen.releaseMbid ?? null,
		recordingMbid: listen.recordingMbid ?? null
	}));
}

export async function fetchLastFmApiPage(params: {
	username: string;
	apiKey: string;
	page?: number;
	limit?: number;
	from?: number;
}): Promise<LastFmApiPageResult> {
	const username = params.username.trim();
	const apiKey = params.apiKey.trim();
	if (!username) throw new Error('Last.fm username is required');
	if (!apiKey) throw new Error('Last.fm API key is required');

	const page = Math.max(1, Math.floor(params.page ?? 1));
	const limit = Math.min(200, Math.max(1, Math.floor(params.limit ?? 200)));

	const url = new URL('https://ws.audioscrobbler.com/2.0/');
	url.searchParams.set('method', 'user.getrecenttracks');
	url.searchParams.set('user', username);
	url.searchParams.set('api_key', apiKey);
	url.searchParams.set('format', 'json');
	url.searchParams.set('limit', String(limit));
	url.searchParams.set('page', String(page));
	if (typeof params.from === 'number' && Number.isFinite(params.from) && params.from > 0) {
		url.searchParams.set('from', String(Math.floor(params.from)));
	}

	const res = await fetch(url.href, {
		headers: { 'User-Agent': 'FediScrobble/0.3.0 (https://fediscrobble.app)' },
		signal: AbortSignal.timeout(12000)
	});

	if (res.status === 429) {
		const retryAfterHeader = Number.parseInt(res.headers.get('retry-after') || '', 10);
		const retryAfter =
			Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader : 5;
		throw new LastFmRateLimitError('Last.fm API rate limit exceeded', retryAfter);
	}

	if (!res.ok) {
		throw new Error(`Last.fm API returned HTTP ${res.status}`);
	}

	const data = (await res.json()) as {
		error?: number;
		message?: string;
		recenttracks?: {
			track?:
				| Array<{
						name?: string;
						mbid?: string;
						artist?: { '#text'?: string };
						album?: { '#text'?: string; mbid?: string };
						date?: { uts?: string };
						'@attr'?: { nowplaying?: string };
				  }>
				| {
						name?: string;
						mbid?: string;
						artist?: { '#text'?: string };
						album?: { '#text'?: string; mbid?: string };
						date?: { uts?: string };
						'@attr'?: { nowplaying?: string };
				  };
			'@attr'?: { totalPages?: string; total?: string; page?: string };
		};
	};

	if (data.error === 29) {
		throw new LastFmRateLimitError(
			`Last.fm API rate limit exceeded: ${data.message || 'Too many requests'}`,
			5
		);
	}

	if (data.error) {
		throw new Error(`Last.fm API error: ${data.message || data.error}`);
	}

	const rawTrackField = data.recenttracks?.track;
	const tracks = Array.isArray(rawTrackField)
		? rawTrackField
		: rawTrackField
			? [rawTrackField]
			: [];

	const entries: LastFmTrackEntry[] = [];
	let nowPlaying: LastFmNowPlayingEntry | null = null;
	let invalid = 0;

	for (const item of tracks) {
		const artistName = item.artist?.['#text']?.trim() || '';
		const trackName = item.name?.trim() || '';
		const albumName = item.album?.['#text']?.trim() || '';

		if (item['@attr']?.nowplaying === 'true') {
			if (artistName && trackName && !nowPlaying) {
				nowPlaying = {
					artistName,
					albumName,
					trackName,
					releaseMbid: item.album?.mbid?.trim() || null,
					recordingMbid: item.mbid?.trim() || null
				};
			}
			continue;
		}

		const listenedAt = parseImportTimestamp(item.date?.uts);
		if (!artistName || !trackName || !listenedAt) {
			invalid += 1;
			continue;
		}

		entries.push({
			artistName,
			albumName,
			trackName,
			listenedAt,
			releaseMbid: item.album?.mbid?.trim() || null,
			recordingMbid: item.mbid?.trim() || null
		});
	}

	const rawTotalPages = Number.parseInt(data.recenttracks?.['@attr']?.totalPages || '0', 10);
	const totalPages =
		Number.isFinite(rawTotalPages) && rawTotalPages >= 0
			? rawTotalPages
			: tracks.length > 0
				? page
				: 0;
	const rawTotalTracks = Number.parseInt(data.recenttracks?.['@attr']?.total || '0', 10);
	const totalTracks = Number.isFinite(rawTotalTracks) && rawTotalTracks >= 0 ? rawTotalTracks : 0;
	const hasMore = page < totalPages && tracks.length > 0;

	return {
		entries,
		nowPlaying,
		page,
		totalPages,
		totalTracks,
		hasMore,
		invalid
	};
}

export async function fetchLastFmApiHistory(params: {
	username: string;
	apiKey: string;
	maxPages?: number;
}): Promise<LastFmTrackEntry[]> {
	const maxPages = Math.min(10, Math.max(1, Math.floor(params.maxPages ?? 5)));
	const entries: LastFmTrackEntry[] = [];

	for (let page = 1; page <= maxPages; page++) {
		const pageResult = await fetchLastFmApiPage({
			username: params.username,
			apiKey: params.apiKey,
			page
		});
		entries.push(...pageResult.entries);
		if (!pageResult.hasMore) {
			break;
		}
	}

	return entries;
}

export async function importLastFmEntries(
	actorId: string,
	entries: LastFmTrackEntry[],
	visibility: ScrobbleVisibility = 'public',
	options?: { singleTransaction?: boolean }
): Promise<{ parsed: number; imported: number; duplicates: number }> {
	const [acct] = await db
		.select({ prefsJson: localAccounts.prefsJson })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, actorId))
		.limit(1);
	const applyRulesOnImport = parseAccountPrefs(acct?.prefsJson).applyEditRulesOnImport;
	const batch = await recordScrobblesBatch(
		actorId,
		entries.map((entry) => ({
			artistName: entry.artistName,
			albumName: entry.albumName,
			trackName: entry.trackName,
			listenedAt: entry.listenedAt,
			releaseMbid: entry.releaseMbid ?? null,
			recordingMbid: entry.recordingMbid ?? null,
			source: 'lastfm-import',
			visibility,
			skipFederation: true,
			skipStream: true
		})),
		{
			...(options?.singleTransaction ? { chunkSize: Math.max(1, entries.length) } : {}),
			skipArtworkLookup: true,
			skipEditRules: !applyRulesOnImport
		}
	);

	return {
		parsed: entries.length,
		imported: batch.recorded,
		duplicates: batch.duplicates
	};
}

export interface IncomingBatchListen {
	artistName?: unknown;
	trackName?: unknown;
	albumName?: unknown;
	albumArtist?: unknown;
	listenedAt?: unknown;
	durationMs?: unknown;
	releaseMbid?: unknown;
	recordingMbid?: unknown;
	trackMbId?: unknown;
	artistMbids?: unknown;
	isrc?: unknown;
	originUrl?: unknown;
	mediaPlayer?: unknown;
	visibility?: unknown;
}

export interface BatchImportResult {
	received: number;
	imported: number;
	duplicates: number;
	invalid: number;
	errors: string[];
}

const MAX_BATCH_ERROR_SAMPLES = 20;

export async function importNormalizedBatch(
	actorId: string,
	rawListens: unknown[],
	options: {
		source?: string;
		visibility?: ScrobbleVisibility;
	} = {}
): Promise<BatchImportResult> {
	const visibility: ScrobbleVisibility = options.visibility ?? 'public';
	const source = (options.source?.trim() || 'archive-import').slice(0, 64);

	const validInputs: ScrobbleInput[] = [];
	const errors: string[] = [];
	let invalid = 0;

	const recordError = (index: number, reason: string) => {
		invalid += 1;
		if (errors.length < MAX_BATCH_ERROR_SAMPLES) {
			errors.push(`Row ${index + 1}: ${reason}`);
		}
	};

	for (let i = 0; i < rawListens.length; i++) {
		const raw = rawListens[i];
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
			recordError(i, 'Listen entry must be an object');
			continue;
		}
		const item = raw as IncomingBatchListen;
		const artistName = typeof item.artistName === 'string' ? item.artistName.trim() : '';
		const trackName = typeof item.trackName === 'string' ? item.trackName.trim() : '';
		const albumName = typeof item.albumName === 'string' ? item.albumName.trim() : '';

		if (!artistName) {
			recordError(i, 'Missing artistName');
			continue;
		}
		if (!trackName) {
			recordError(i, 'Missing trackName');
			continue;
		}

		const listenedAt =
			item.listenedAt instanceof Date
				? Number.isNaN(item.listenedAt.getTime())
					? null
					: item.listenedAt
				: parseImportTimestamp(item.listenedAt as string | number | undefined);
		if (!listenedAt) {
			recordError(i, 'Missing or invalid listenedAt timestamp');
			continue;
		}

		let durationMs: number | null = null;
		if (item.durationMs !== undefined && item.durationMs !== null) {
			if (
				typeof item.durationMs === 'number' &&
				Number.isFinite(item.durationMs) &&
				item.durationMs > 0
			) {
				durationMs = Math.round(item.durationMs);
			}
		}

		const releaseMbid =
			typeof item.releaseMbid === 'string' && item.releaseMbid.trim()
				? item.releaseMbid.trim()
				: null;
		const recordingMbid =
			typeof item.recordingMbid === 'string' && item.recordingMbid.trim()
				? item.recordingMbid.trim()
				: null;
		const albumArtist =
			typeof item.albumArtist === 'string' && item.albumArtist.trim()
				? item.albumArtist.trim().slice(0, 300)
				: null;
		const trackMbId =
			typeof item.trackMbId === 'string' && item.trackMbId.trim() ? item.trackMbId.trim() : null;
		const isrc = typeof item.isrc === 'string' && item.isrc.trim() ? item.isrc.trim() : null;
		const originUrl =
			typeof item.originUrl === 'string' && item.originUrl.trim() ? item.originUrl.trim() : null;
		const mediaPlayer =
			typeof item.mediaPlayer === 'string' && item.mediaPlayer.trim()
				? item.mediaPlayer.trim().slice(0, 120)
				: null;
		let artistMbids: ArtistMbidCredit[] | null = null;
		if (Array.isArray(item.artistMbids)) {
			const clean: ArtistMbidCredit[] = [];
			for (const entry of item.artistMbids.slice(0, 20)) {
				if (typeof entry === 'string' && entry.trim()) {
					clean.push({
						name: clean.length === 0 ? artistName : `Artist ${clean.length + 1}`,
						mbid: entry.trim()
					});
				} else if (
					entry &&
					typeof entry === 'object' &&
					typeof (entry as { name?: unknown }).name === 'string' &&
					(entry as { name: string }).name.trim()
				) {
					const rawMbid = (entry as { mbid?: unknown }).mbid;
					clean.push({
						name: (entry as { name: string }).name.trim(),
						mbid: typeof rawMbid === 'string' && rawMbid.trim() ? rawMbid.trim() : null
					});
				}
			}
			if (clean.length > 0) artistMbids = clean;
		}
		const itemVisibility: ScrobbleVisibility =
			item.visibility === 'public' ||
			item.visibility === 'unlisted' ||
			item.visibility === 'followers'
				? item.visibility
				: visibility;

		validInputs.push({
			artistName,
			trackName,
			albumName,
			...(albumArtist ? { albumArtist } : {}),
			listenedAt,
			durationMs,
			releaseMbid,
			recordingMbid,
			...(trackMbId ? { trackMbId } : {}),
			...(artistMbids ? { artistMbids } : {}),
			...(isrc ? { isrc } : {}),
			...(originUrl ? { originUrl } : {}),
			...(mediaPlayer ? { mediaPlayer } : {}),
			source,
			visibility: itemVisibility,
			skipFederation: true,
			skipStream: true
		});
	}

	if (validInputs.length === 0) {
		return {
			received: rawListens.length,
			imported: 0,
			duplicates: 0,
			invalid,
			errors
		};
	}

	const [acct] = await db
		.select({ prefsJson: localAccounts.prefsJson })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, actorId))
		.limit(1);
	const applyRulesOnImport = parseAccountPrefs(acct?.prefsJson).applyEditRulesOnImport;

	const batch = await recordScrobblesBatch(actorId, validInputs, {
		chunkSize: validInputs.length,
		skipArtworkLookup: true,
		skipEditRules: !applyRulesOnImport
	});

	return {
		received: rawListens.length,
		imported: batch.recorded,
		duplicates: batch.duplicates,
		invalid,
		errors
	};
}

const CSV_HEADER_COLUMNS = [
	'uts',
	'utc_time',
	'artist',
	'artist_mbid',
	'album',
	'album_mbid',
	'track',
	'track_mbid',
	'recording_mbid',
	'isrc',
	'duration_ms',
	'visibility',
	'source'
] as const;

/**
 * RFC 4180 CSV escaping plus spreadsheet formula-injection neutralization.
 * Leading =, +, -, @, tab or carriage return in a cell gets a single quote prefix.
 */
export function csvEscapeCell(raw: unknown): string {
	const value =
		typeof raw === 'string'
			? raw
			: typeof raw === 'number' || typeof raw === 'boolean'
				? String(raw)
				: '';
	if (value === '') return '';
	const first = value.charCodeAt(0);
	const dangerous =
		first === 0x3d || // =
		first === 0x2b || // +
		first === 0x2d || // -
		first === 0x40 || // @
		first === 0x09 || // tab
		first === 0x0d; // carriage return
	const guarded = dangerous ? `'${value}` : value;
	let needsQuote = false;
	for (let i = 0; i < guarded.length; i += 1) {
		const code = guarded.charCodeAt(i);
		if (code === 0x22 || code === 0x2c || code === 0x0a || code === 0x0d) {
			needsQuote = true;
			break;
		}
	}
	return needsQuote ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

function buildListenMetadata(scrobble: typeof scrobbles.$inferSelect, releaseMbid: string | null) {
	const artistMbids: string[] = [];
	if (scrobble.artistMbidsJson) {
		try {
			const parsed = JSON.parse(scrobble.artistMbidsJson) as unknown;
			if (Array.isArray(parsed)) {
				for (const entry of parsed) {
					if (entry && typeof entry === 'object') {
						const mbid = (entry as { mbid?: unknown }).mbid;
						if (typeof mbid === 'string' && mbid.trim()) artistMbids.push(mbid.trim());
					}
				}
			}
		} catch {
			// ignore malformed json
		}
	}
	const trackMbid = scrobble.trackMbId ?? scrobble.recordingMbid ?? null;
	return {
		artistMbids,
		trackMbid,
		releaseMbid: releaseMbid ?? null,
		isrc: scrobble.isrc ?? null,
		originUrl: scrobble.originUrl ?? null,
		mediaPlayer: scrobble.mediaPlayer ?? null
	};
}

export async function exportListenBrainzArchive(actorId: string) {
	const [actorRow] = await db
		.select({
			handle: actors.handle,
			uri: actors.uri,
			username: localAccounts.username
		})
		.from(actors)
		.leftJoin(localAccounts, eq(localAccounts.actorId, actors.id))
		.where(eq(actors.id, actorId))
		.limit(1);

	const rows = await db
		.select({
			scrobble: scrobbles,
			mbid: releases.mbid
		})
		.from(scrobbles)
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(eq(scrobbles.actorId, actorId))
		.orderBy(desc(scrobbles.listenedAt));

	return {
		format: 'listenbrainz',
		version: '1',
		exported_at: new Date().toISOString(),
		actor: {
			handle: actorRow?.handle ?? '',
			username: actorRow?.username ?? '',
			uri: actorRow?.uri ?? ''
		},
		count: rows.length,
		listens: rows.map(({ scrobble, mbid }) => {
			const meta = buildListenMetadata(scrobble, mbid);
			return {
				listened_at: Math.floor(scrobble.listenedAt.getTime() / 1000),
				track_metadata: {
					artist_name: scrobble.artistName,
					track_name: scrobble.trackName,
					...(scrobble.albumName ? { release_name: scrobble.albumName } : {}),
					...(scrobble.albumArtist ? { album_artist: scrobble.albumArtist } : {}),
					additional_info: {
						...(scrobble.durationMs ? { duration_ms: scrobble.durationMs } : {}),
						...(meta.releaseMbid ? { release_mbid: meta.releaseMbid } : {}),
						...(scrobble.recordingMbid ? { recording_mbid: scrobble.recordingMbid } : {}),
						...(meta.trackMbid ? { track_mbid: meta.trackMbid } : {}),
						...(meta.artistMbids.length > 0 ? { artist_mbids: meta.artistMbids } : {}),
						...(meta.isrc ? { isrc: meta.isrc } : {}),
						...(meta.originUrl ? { origin_url: meta.originUrl } : {}),
						...(meta.mediaPlayer ? { media_player: meta.mediaPlayer } : {}),
						submission_client: scrobble.source,
						fediscrobble_visibility: scrobble.visibility
					}
				}
			};
		})
	};
}

export async function exportCsvArchive(actorId: string): Promise<string> {
	const rows = await db
		.select({
			scrobble: scrobbles,
			mbid: releases.mbid
		})
		.from(scrobbles)
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(eq(scrobbles.actorId, actorId))
		.orderBy(desc(scrobbles.listenedAt));

	const lines: string[] = [CSV_HEADER_COLUMNS.join(',')];
	for (const { scrobble, mbid } of rows) {
		const meta = buildListenMetadata(scrobble, mbid);
		const cells: unknown[] = [
			Math.floor(scrobble.listenedAt.getTime() / 1000),
			scrobble.listenedAt.toISOString(),
			scrobble.artistName,
			meta.artistMbids.join(';'),
			scrobble.albumName,
			meta.releaseMbid ?? '',
			scrobble.trackName,
			meta.trackMbid ?? '',
			scrobble.recordingMbid ?? '',
			meta.isrc ?? '',
			scrobble.durationMs ?? '',
			scrobble.visibility,
			scrobble.source
		];
		lines.push(cells.map((c) => csvEscapeCell(c)).join(','));
	}
	return lines.join('\r\n');
}

export async function exportJsonlArchive(actorId: string): Promise<string> {
	const archive = await exportListenBrainzArchive(actorId);
	return archive.listens.map((listen) => JSON.stringify(listen)).join('\n');
}

const LASTFM_CSV_HEADER_COLUMNS = [
	'artist',
	'album',
	'track',
	'timestamp',
	'album_artist',
	'duration'
] as const;

/**
 * Last.fm-compatible CSV ready for Open Scrobbler, Last.fm Scrubbler, and Finale.
 * Uses RFC 4180 quoting plus spreadsheet formula-injection neutralization.
 */
export async function exportLastFmCsvArchive(actorId: string): Promise<string> {
	const rows = await db
		.select({
			scrobble: scrobbles
		})
		.from(scrobbles)
		.where(eq(scrobbles.actorId, actorId))
		.orderBy(desc(scrobbles.listenedAt));

	const lines: string[] = [LASTFM_CSV_HEADER_COLUMNS.join(',')];
	for (const { scrobble } of rows) {
		lines.push(formatLastFmCsvRow(scrobble));
	}
	return lines.join('\r\n');
}

const EXPORT_STREAM_BATCH_SIZE = 500;

function formatCsvRow(scrobble: typeof scrobbles.$inferSelect, mbid: string | null): string {
	const meta = buildListenMetadata(scrobble, mbid);
	const cells: unknown[] = [
		Math.floor(scrobble.listenedAt.getTime() / 1000),
		scrobble.listenedAt.toISOString(),
		scrobble.artistName,
		meta.artistMbids.join(';'),
		scrobble.albumName,
		meta.releaseMbid ?? '',
		scrobble.trackName,
		meta.trackMbid ?? '',
		scrobble.recordingMbid ?? '',
		meta.isrc ?? '',
		scrobble.durationMs ?? '',
		scrobble.visibility,
		scrobble.source
	];
	return cells.map((c) => csvEscapeCell(c)).join(',');
}

function formatLastFmCsvRow(scrobble: typeof scrobbles.$inferSelect): string {
	const isoUtc = scrobble.listenedAt.toISOString().replace(/\.\d{3}Z$/, 'Z');
	const durationSeconds =
		scrobble.durationMs && scrobble.durationMs > 0 ? Math.round(scrobble.durationMs / 1000) : '';
	const cells: unknown[] = [
		scrobble.artistName,
		scrobble.albumName,
		scrobble.trackName,
		isoUtc,
		scrobble.albumArtist ?? '',
		durationSeconds
	];
	return cells.map((c) => csvEscapeCell(c)).join(',');
}

function formatJsonlItem(scrobble: typeof scrobbles.$inferSelect, mbid: string | null): string {
	const meta = buildListenMetadata(scrobble, mbid);
	return JSON.stringify({
		listened_at: Math.floor(scrobble.listenedAt.getTime() / 1000),
		track_metadata: {
			artist_name: scrobble.artistName,
			track_name: scrobble.trackName,
			...(scrobble.albumName ? { release_name: scrobble.albumName } : {}),
			...(scrobble.albumArtist ? { album_artist: scrobble.albumArtist } : {}),
			additional_info: {
				...(scrobble.durationMs ? { duration_ms: scrobble.durationMs } : {}),
				...(meta.releaseMbid ? { release_mbid: meta.releaseMbid } : {}),
				...(scrobble.recordingMbid ? { recording_mbid: scrobble.recordingMbid } : {}),
				...(meta.trackMbid ? { track_mbid: meta.trackMbid } : {}),
				...(meta.artistMbids.length > 0 ? { artist_mbids: meta.artistMbids } : {}),
				...(meta.isrc ? { isrc: meta.isrc } : {}),
				...(meta.originUrl ? { origin_url: meta.originUrl } : {}),
				...(meta.mediaPlayer ? { media_player: meta.mediaPlayer } : {}),
				submission_client: scrobble.source,
				fediscrobble_visibility: scrobble.visibility
			}
		}
	});
}

function createExportStream(
	actorId: string,
	header: string | null,
	separator: string,
	formatRow: (scrobble: typeof scrobbles.$inferSelect, mbid: string | null) => string
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	let cursorMs: number | null = null;
	let cursorId: string | null = null;
	let wroteHeader = header === null;
	let wroteAnyRow = false;

	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (!wroteHeader && header !== null) {
				wroteHeader = true;
				controller.enqueue(encoder.encode(header));
				return;
			}
			const cursorClause =
				cursorMs !== null && cursorId !== null
					? or(
							lt(scrobbles.listenedAt, new Date(cursorMs)),
							and(eq(scrobbles.listenedAt, new Date(cursorMs)), lt(scrobbles.id, cursorId))
						)
					: undefined;
			const whereClause = cursorClause
				? and(eq(scrobbles.actorId, actorId), cursorClause)
				: eq(scrobbles.actorId, actorId);
			const rows = db
				.select({ scrobble: scrobbles, mbid: releases.mbid })
				.from(scrobbles)
				.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(whereClause)
				.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
				.limit(EXPORT_STREAM_BATCH_SIZE)
				.all();
			if (rows.length === 0) {
				controller.close();
				return;
			}
			let chunk = '';
			for (const { scrobble, mbid } of rows) {
				if (wroteAnyRow || header !== null) {
					chunk += separator;
				}
				wroteAnyRow = true;
				chunk += formatRow(scrobble, mbid);
			}
			const last = rows[rows.length - 1].scrobble;
			cursorMs = last.listenedAt.getTime();
			cursorId = last.id;
			controller.enqueue(encoder.encode(chunk));
			if (rows.length < EXPORT_STREAM_BATCH_SIZE) {
				controller.close();
			}
		}
	});
}

export function streamCsvArchive(actorId: string): ReadableStream<Uint8Array> {
	return createExportStream(actorId, CSV_HEADER_COLUMNS.join(','), '\r\n', formatCsvRow);
}

export function streamLastFmCsvArchive(actorId: string): ReadableStream<Uint8Array> {
	return createExportStream(actorId, LASTFM_CSV_HEADER_COLUMNS.join(','), '\r\n', (s) =>
		formatLastFmCsvRow(s)
	);
}

export function streamJsonlArchive(actorId: string): ReadableStream<Uint8Array> {
	return createExportStream(actorId, null, '\n', formatJsonlItem);
}

/**
 * Complete, self-describing, platform-agnostic JSON takeout archive containing
 * all user-owned FediScrobble data (never includes credentials, keys, or tokens).
 */
export async function exportPortableTakeoutArchive(actorId: string, originFallback?: string) {
	const origin = getPublicOrigin(originFallback);
	const [
		actorRow,
		scrobbleRows,
		feedbackRows,
		tagRows,
		rotationRows,
		obsessionRows,
		ruleRows,
		followRows
	] = await Promise.all([
		db
			.select({
				handle: actors.handle,
				uri: actors.uri,
				displayName: actors.displayName,
				summary: actors.summary,
				username: localAccounts.username,
				instanceDomain: localAccounts.instanceDomain,
				mastodonActorUri: localAccounts.mastodonActorUri,
				defaultVisibility: localAccounts.defaultVisibility,
				createdAt: localAccounts.createdAt
			})
			.from(actors)
			.leftJoin(localAccounts, eq(localAccounts.actorId, actors.id))
			.where(eq(actors.id, actorId))
			.limit(1)
			.then((r) => r[0] ?? null),
		db
			.select({
				scrobble: scrobbles,
				releaseMbid: releases.mbid
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(eq(scrobbles.actorId, actorId))
			.orderBy(desc(scrobbles.listenedAt)),
		db
			.select()
			.from(trackFeedback)
			.where(eq(trackFeedback.actorId, actorId))
			.orderBy(desc(trackFeedback.createdAt)),
		db
			.select()
			.from(userTags)
			.where(eq(userTags.actorId, actorId))
			.orderBy(desc(userTags.createdAt)),
		db
			.select()
			.from(rotationItems)
			.where(eq(rotationItems.actorId, actorId))
			.orderBy(asc(rotationItems.position), desc(rotationItems.createdAt)),
		db
			.select()
			.from(obsessions)
			.where(eq(obsessions.actorId, actorId))
			.orderBy(desc(obsessions.startedAt)),
		db
			.select()
			.from(editRules)
			.where(eq(editRules.actorId, actorId))
			.orderBy(asc(editRules.priority), asc(editRules.createdAt)),
		db
			.select({
				handle: actors.handle,
				uri: actors.uri,
				displayName: actors.displayName,
				state: apFollows.state,
				createdAt: apFollows.createdAt
			})
			.from(apFollows)
			.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
			.where(eq(apFollows.followerActorId, actorId))
			.orderBy(desc(apFollows.createdAt))
	]);

	const lovedCount = feedbackRows.filter((f) => f.score > 0).length;
	const hatedCount = feedbackRows.filter((f) => f.score < 0).length;

	return {
		format: 'fediscrobble-portable',
		schema_version: '1.0',
		exported_at: new Date().toISOString(),
		source_origin: origin,
		profile: {
			handle: actorRow?.handle ?? '',
			username: actorRow?.username ?? '',
			display_name: actorRow?.displayName ?? '',
			summary: actorRow?.summary ?? '',
			uri: actorRow?.uri ?? '',
			mastodon_actor_uri: actorRow?.mastodonActorUri ?? '',
			instance_domain: actorRow?.instanceDomain ?? '',
			default_visibility: actorRow?.defaultVisibility ?? 'public',
			created_at: actorRow?.createdAt ? actorRow.createdAt.toISOString() : null
		},
		counts: {
			scrobbles: scrobbleRows.length,
			loved_tracks: lovedCount,
			hated_tracks: hatedCount,
			tags: tagRows.length,
			rotation_items: rotationRows.length,
			obsessions: obsessionRows.length,
			edit_rules: ruleRows.length,
			following: followRows.length
		},
		scrobbles: scrobbleRows.map(({ scrobble, releaseMbid }) => {
			const meta = buildListenMetadata(scrobble, releaseMbid);
			return {
				id: scrobble.id,
				listened_at: scrobble.listenedAt.toISOString(),
				uts: Math.floor(scrobble.listenedAt.getTime() / 1000),
				artist: scrobble.artistName,
				track: scrobble.trackName,
				album: scrobble.albumName,
				album_artist: scrobble.albumArtist ?? null,
				duration_ms: scrobble.durationMs ?? null,
				visibility: scrobble.visibility,
				source: scrobble.source,
				media_player: meta.mediaPlayer,
				origin_url: meta.originUrl,
				isrc: meta.isrc,
				musicbrainz: {
					artist_mbids: meta.artistMbids,
					release_mbid: meta.releaseMbid,
					recording_mbid: scrobble.recordingMbid ?? null,
					track_mbid: meta.trackMbid
				}
			};
		}),
		feedback: feedbackRows.map((row) => ({
			score: row.score,
			sentiment: row.score >= 0 ? 'loved' : 'hated',
			artist: row.artistName,
			track: row.trackName,
			album: row.albumName,
			duration_ms: row.durationMs ?? null,
			recording_mbid: row.recordingMbid ?? null,
			release_mbid: row.releaseMbid ?? null,
			visibility: row.visibility,
			created_at: row.createdAt.toISOString()
		})),
		tags: tagRows.map((row) => ({
			entity_type: row.entityType,
			artist: row.entityArtistName,
			name: row.entityName,
			tag: row.tag,
			visibility: row.visibility,
			created_at: row.createdAt.toISOString()
		})),
		rotation: rotationRows.map((row) => ({
			position: row.position,
			artist: row.artistName,
			album: row.albumName,
			note: row.note,
			cover_url: row.coverUrl ?? null,
			created_at: row.createdAt.toISOString()
		})),
		obsessions: obsessionRows.map((row) => ({
			artist: row.artistName,
			track: row.trackName,
			album: row.albumName,
			reason: row.reason,
			recording_mbid: row.recordingMbid ?? null,
			visibility: row.visibility,
			started_at: row.startedAt.toISOString(),
			expires_at: row.expiresAt.toISOString(),
			ended_at: row.endedAt ? row.endedAt.toISOString() : null
		})),
		edit_rules: ruleRows.map((row) => {
			let regexFields: string[] = [];
			try {
				const parsed = JSON.parse(row.regexFieldsJson) as unknown;
				if (Array.isArray(parsed)) {
					regexFields = parsed.filter((v): v is string => typeof v === 'string');
				}
			} catch {
				regexFields = [];
			}
			return {
				kind: row.kind,
				name: row.name,
				enabled: row.enabled,
				priority: row.priority,
				match: {
					artist: row.matchArtist ?? null,
					track: row.matchTrack ?? null,
					album: row.matchAlbum ?? null
				},
				regex: {
					pattern: row.regexPattern ?? null,
					flags: row.regexFlags,
					fields: regexFields,
					extract_mode: row.extractMode,
					extract_source_field: row.extractSourceField
				},
				replace: {
					artist: row.replaceArtist ?? null,
					track: row.replaceTrack ?? null,
					album: row.replaceAlbum ?? null,
					album_artist: row.replaceAlbumArtist ?? null
				},
				stop_after_match: row.stopAfterMatch,
				created_at: row.createdAt.toISOString()
			};
		}),
		following: followRows.map((row) => ({
			handle: row.handle,
			uri: row.uri,
			display_name: row.displayName,
			state: row.state,
			followed_at: row.createdAt.toISOString()
		}))
	};
}

export const DEFAULT_LISTENBRAINZ_SERVER_URL = 'https://api.listenbrainz.org';
export const DEFAULT_LISTENBRAINZ_EXPORT_BATCH_SIZE = 250;
export const MAX_LISTENBRAINZ_EXPORT_BATCH_SIZE = 500;
const EXPORT_USER_AGENT = 'FediScrobble/0.4.0 (https://fediscrobble.app)';

export class ListenBrainzExportAuthError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ListenBrainzExportAuthError';
	}
}

export class ListenBrainzExportRateLimitError extends Error {
	readonly retryAfterSeconds: number;

	constructor(message: string, retryAfterSeconds = 5) {
		super(message);
		this.name = 'ListenBrainzExportRateLimitError';
		this.retryAfterSeconds = Math.max(1, Math.min(120, Math.floor(retryAfterSeconds)));
	}
}

export interface ListenBrainzExportBatchResult {
	submitted: number;
	total: number;
	offset: number;
	nextOffset: number;
	hasMore: boolean;
	targetUser: string | null;
	serverUrl: string;
	rateLimitRemaining: number | null;
	rateLimitResetIn: number | null;
}

export function normalizeListenBrainzServerUrl(raw?: string | null): string {
	const candidate = (raw ?? '').trim() || DEFAULT_LISTENBRAINZ_SERVER_URL;
	const parsed = assertPublicHttpUrl(candidate, 'ListenBrainz server URL');
	if (parsed.search || parsed.hash) {
		throw new Error('ListenBrainz server URL must not include a query string or fragment');
	}
	const path = parsed.pathname.replace(/\/+$/, '');
	return `${parsed.origin}${path}`;
}

function parseRateLimitSeconds(headers: Headers, fallback = 5): number {
	const raw = headers.get('retry-after') || headers.get('x-ratelimit-reset-in') || '';
	const parsed = Number.parseInt(raw.trim(), 10);
	if (Number.isFinite(parsed) && parsed > 0) return parsed;
	return fallback;
}

function parseOptionalHeaderInt(headers: Headers, name: string): number | null {
	const raw = headers.get(name);
	if (!raw) return null;
	const n = Number.parseInt(raw.trim(), 10);
	return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Push a batch of FediScrobble listens directly to ListenBrainz (or any
 * ListenBrainz-compatible server) using `/1/submit-listens` with
 * `listen_type: "import"`. The supplied user token is never persisted or logged.
 */
export async function pushListenBrainzExportBatch(params: {
	actorId: string;
	token: string;
	serverUrl?: string | null;
	includeFollowersOnly?: boolean;
	offset?: number;
	batchSize?: number;
	validateToken?: boolean;
}): Promise<ListenBrainzExportBatchResult> {
	const token = params.token.trim();
	if (!token) {
		throw new ListenBrainzExportAuthError('ListenBrainz user token is required');
	}
	if (token.length > 256) {
		throw new ListenBrainzExportAuthError('ListenBrainz user token is too long');
	}

	const serverUrl = normalizeListenBrainzServerUrl(params.serverUrl);
	const includeFollowersOnly = Boolean(params.includeFollowersOnly);
	const offset = Math.max(0, Math.floor(params.offset ?? 0));
	const batchSize = Math.max(
		1,
		Math.min(
			MAX_LISTENBRAINZ_EXPORT_BATCH_SIZE,
			Math.floor(params.batchSize ?? DEFAULT_LISTENBRAINZ_EXPORT_BATCH_SIZE)
		)
	);
	const shouldValidate = params.validateToken ?? offset === 0;

	let targetUser: string | null = null;
	if (shouldValidate) {
		const validateRes = await safePublicFetch(`${serverUrl}/1/validate-token`, {
			method: 'GET',
			headers: {
				Authorization: `Token ${token}`,
				Accept: 'application/json',
				'User-Agent': EXPORT_USER_AGENT
			},
			signal: AbortSignal.timeout(12_000)
		});

		if (validateRes.status === 429) {
			throw new ListenBrainzExportRateLimitError(
				'ListenBrainz rate limit reached while validating token',
				parseRateLimitSeconds(validateRes.headers)
			);
		}
		if (validateRes.status === 401 || validateRes.status === 403) {
			throw new ListenBrainzExportAuthError('ListenBrainz rejected the provided user token');
		}
		if (!validateRes.ok) {
			throw new Error(`ListenBrainz token check failed with HTTP ${validateRes.status}`);
		}

		const data = await readBoundedJson<{ valid?: boolean; user_name?: string; message?: string }>(
			validateRes,
			64 * 1024
		);
		if (!data.valid) {
			throw new ListenBrainzExportAuthError(
				data.message || 'ListenBrainz reported that this user token is invalid'
			);
		}
		targetUser =
			typeof data.user_name === 'string' && data.user_name.trim() ? data.user_name.trim() : null;
	}

	const whereClause = includeFollowersOnly
		? eq(scrobbles.actorId, params.actorId)
		: and(
				eq(scrobbles.actorId, params.actorId),
				inArray(scrobbles.visibility, ['public', 'unlisted'])
			);

	const [countRow, rows] = await Promise.all([
		db
			.select({ total: sql<number>`count(*)` })
			.from(scrobbles)
			.where(whereClause)
			.then((r) => r[0]),
		db
			.select({
				scrobble: scrobbles,
				releaseMbid: releases.mbid
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(whereClause)
			.orderBy(asc(scrobbles.listenedAt), asc(scrobbles.id))
			.limit(batchSize)
			.offset(offset)
	]);

	const total = Number(countRow?.total ?? 0);
	if (rows.length === 0) {
		return {
			submitted: 0,
			total,
			offset,
			nextOffset: offset,
			hasMore: false,
			targetUser,
			serverUrl,
			rateLimitRemaining: null,
			rateLimitResetIn: null
		};
	}

	const payload = rows.map(({ scrobble, releaseMbid }) => {
		const meta = buildListenMetadata(scrobble, releaseMbid);
		return {
			listened_at: Math.floor(scrobble.listenedAt.getTime() / 1000),
			track_metadata: {
				artist_name: scrobble.artistName,
				track_name: scrobble.trackName,
				...(scrobble.albumName ? { release_name: scrobble.albumName } : {}),
				additional_info: {
					submission_client: 'FediScrobble',
					...(scrobble.durationMs ? { duration_ms: scrobble.durationMs } : {}),
					...(meta.releaseMbid ? { release_mbid: meta.releaseMbid } : {}),
					...(scrobble.recordingMbid ? { recording_mbid: scrobble.recordingMbid } : {}),
					...(meta.trackMbid ? { track_mbid: meta.trackMbid } : {}),
					...(meta.artistMbids.length > 0 ? { artist_mbids: meta.artistMbids } : {}),
					...(meta.isrc ? { isrc: meta.isrc } : {}),
					...(meta.originUrl ? { origin_url: meta.originUrl } : {}),
					...(meta.mediaPlayer ? { media_player: meta.mediaPlayer } : {})
				}
			}
		};
	});

	const submitRes = await safePublicFetch(`${serverUrl}/1/submit-listens`, {
		method: 'POST',
		headers: {
			Authorization: `Token ${token}`,
			'Content-Type': 'application/json',
			Accept: 'application/json',
			'User-Agent': EXPORT_USER_AGENT
		},
		body: JSON.stringify({
			listen_type: 'import',
			payload
		}),
		signal: AbortSignal.timeout(20_000)
	});

	if (submitRes.status === 429) {
		await submitRes.body?.cancel().catch(() => {});
		throw new ListenBrainzExportRateLimitError(
			'ListenBrainz rate limit reached; pause briefly and resume',
			parseRateLimitSeconds(submitRes.headers)
		);
	}
	if (submitRes.status === 401 || submitRes.status === 403) {
		await submitRes.body?.cancel().catch(() => {});
		throw new ListenBrainzExportAuthError('ListenBrainz rejected the provided user token');
	}
	if (!submitRes.ok) {
		const errText = await readBoundedText(submitRes, 4096).catch(() => '');
		let errMsg = `ListenBrainz returned HTTP ${submitRes.status}`;
		try {
			const parsedErr = JSON.parse(errText) as { error?: string; message?: string };
			if (parsedErr.error || parsedErr.message) {
				errMsg = `ListenBrainz error: ${parsedErr.error || parsedErr.message}`;
			}
		} catch {
			// keep status message
		}
		throw new Error(errMsg);
	}

	await submitRes.body?.cancel().catch(() => {});

	const nextOffset = offset + rows.length;
	return {
		submitted: rows.length,
		total,
		offset,
		nextOffset,
		hasMore: nextOffset < total,
		targetUser,
		serverUrl,
		rateLimitRemaining: parseOptionalHeaderInt(submitRes.headers, 'x-ratelimit-remaining'),
		rateLimitResetIn: parseOptionalHeaderInt(submitRes.headers, 'x-ratelimit-reset-in')
	};
}

export async function exportActivityStreamsArchive(actorId: string, originFallback?: string) {
	const origin = getPublicOrigin(originFallback);
	const [actorRow] = await db
		.select({
			handle: actors.handle,
			uri: actors.uri,
			username: localAccounts.username
		})
		.from(actors)
		.leftJoin(localAccounts, eq(localAccounts.actorId, actors.id))
		.where(eq(actors.id, actorId))
		.limit(1);

	const username = actorRow?.username ?? 'listener';
	const actorUri = actorRow?.uri ?? `${origin}/users/${encodeURIComponent(username)}`;
	const followersUri = `${origin}/users/${encodeURIComponent(username)}/followers`;
	const publicCollection = 'https://www.w3.org/ns/activitystreams#Public';

	const rows = await db
		.select({
			scrobble: scrobbles,
			mbid: releases.mbid
		})
		.from(scrobbles)
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(eq(scrobbles.actorId, actorId))
		.orderBy(desc(scrobbles.listenedAt));

	const orderedItems = rows.map(({ scrobble, mbid }) => {
		const activityId =
			scrobble.apActivityUri && /^https?:\/\//i.test(scrobble.apActivityUri)
				? scrobble.apActivityUri
				: `${origin}/users/${encodeURIComponent(username)}/listens/${encodeURIComponent(scrobble.id)}`;
		const to = scrobble.visibility === 'public' ? [publicCollection] : [followersUri];
		const cc =
			scrobble.visibility === 'public'
				? [followersUri]
				: scrobble.visibility === 'unlisted'
					? [publicCollection]
					: [];

		return {
			id: activityId,
			type: 'Listen',
			actor: actorUri,
			published: scrobble.listenedAt.toISOString(),
			to,
			cc,
			object: {
				id: `${activityId}#audio`,
				type: 'Audio',
				name: scrobble.trackName,
				summary: scrobble.albumName
					? `${scrobble.artistName} - ${scrobble.albumName}`
					: scrobble.artistName,
				attributedTo: [{ type: 'Person', name: scrobble.artistName }],
				...(scrobble.albumName
					? {
							context: {
								type: 'Collection',
								name: scrobble.albumName,
								...(mbid ? { id: `https://musicbrainz.org/release/${mbid}` } : {})
							}
						}
					: {}),
				...(scrobble.durationMs && scrobble.durationMs > 0
					? { duration: `PT${Math.round(scrobble.durationMs / 1000)}S` }
					: {}),
				url: scrobble.recordingMbid
					? `https://musicbrainz.org/recording/${scrobble.recordingMbid}`
					: mbid
						? `https://musicbrainz.org/release/${mbid}`
						: actorUri,
				content: JSON.stringify({
					trackName: scrobble.trackName,
					artistName: scrobble.artistName,
					albumName: scrobble.albumName || undefined,
					durationMs: scrobble.durationMs || undefined,
					releaseMbid: mbid || undefined,
					recordingMbid: scrobble.recordingMbid || undefined
				})
			}
		};
	});

	return {
		'@context': ['https://www.w3.org/ns/activitystreams'],
		id: `${actorUri}/outbox`,
		type: 'OrderedCollection',
		attributedTo: actorUri,
		published: new Date().toISOString(),
		totalItems: orderedItems.length,
		orderedItems
	};
}
