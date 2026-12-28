import { desc, eq } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, releases, scrobbles } from './db/schema';
import { getPublicOrigin } from './federation';
import { recordScrobblesBatch, type ScrobbleInput, type ScrobbleVisibility } from './scrobble';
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
			skipArtworkLookup: true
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
	listenedAt?: unknown;
	durationMs?: unknown;
	releaseMbid?: unknown;
	recordingMbid?: unknown;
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

		validInputs.push({
			artistName,
			trackName,
			albumName,
			listenedAt,
			durationMs,
			releaseMbid,
			recordingMbid,
			source,
			visibility,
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

	const batch = await recordScrobblesBatch(actorId, validInputs, {
		chunkSize: validInputs.length,
		skipArtworkLookup: true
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
