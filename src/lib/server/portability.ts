import { desc, eq } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, releases, scrobbles } from './db/schema';
import { getPublicOrigin } from './federation';
import { recordScrobble, type ScrobbleVisibility } from './scrobble';

export interface LastFmTrackEntry {
	artistName: string;
	albumName: string;
	trackName: string;
	listenedAt: Date;
	releaseMbid?: string | null;
	recordingMbid?: string | null;
}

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

function parseTimestamp(raw: string | undefined): Date | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;

	// Unix timestamp in seconds or milliseconds
	if (/^\d{9,13}$/.test(trimmed)) {
		const num = Number(trimmed);
		const ms = trimmed.length <= 10 ? num * 1000 : num;
		const d = new Date(ms);
		return Number.isNaN(d.getTime()) ? null : d;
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

export function parseLastFmCsv(csvText: string): LastFmTrackEntry[] {
	const rows = parseCsvRows(csvText);
	if (rows.length === 0) return [];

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
		'recording_mbid'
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
		recordingMbidIdx = firstRowLower.findIndex((h) => h === 'track_mbid' || h === 'recording_mbid');
	}

	const startIndex = hasHeader ? 1 : 0;
	const entries: LastFmTrackEntry[] = [];

	for (let i = startIndex; i < rows.length; i++) {
		const cols = rows[i];
		const artistName = (artistIdx >= 0 ? cols[artistIdx] : '')?.trim() || '';
		const trackName = (trackIdx >= 0 ? cols[trackIdx] : '')?.trim() || '';
		const albumName = (albumIdx >= 0 ? cols[albumIdx] : '')?.trim() || '';

		if (!artistName || !trackName) continue;

		const rawTime =
			(utsIdx >= 0 && cols[utsIdx]?.trim() ? cols[utsIdx] : undefined) ??
			(dateIdx >= 0 ? cols[dateIdx] : undefined);
		const listenedAt = parseTimestamp(rawTime);
		if (!listenedAt) continue;

		const releaseMbid =
			releaseMbidIdx >= 0 && cols[releaseMbidIdx]?.trim() ? cols[releaseMbidIdx].trim() : null;
		const recordingMbid =
			recordingMbidIdx >= 0 && cols[recordingMbidIdx]?.trim()
				? cols[recordingMbidIdx].trim()
				: null;

		entries.push({
			artistName,
			albumName,
			trackName,
			listenedAt,
			releaseMbid,
			recordingMbid
		});
	}

	return entries;
}

export async function fetchLastFmApiHistory(params: {
	username: string;
	apiKey: string;
	maxPages?: number;
}): Promise<LastFmTrackEntry[]> {
	const username = params.username.trim();
	const apiKey = params.apiKey.trim();
	if (!username) throw new Error('Last.fm username is required');
	if (!apiKey) throw new Error('Last.fm API key is required');

	const maxPages = Math.min(10, Math.max(1, Math.floor(params.maxPages ?? 5)));
	const entries: LastFmTrackEntry[] = [];

	for (let page = 1; page <= maxPages; page++) {
		const url = new URL('https://ws.audioscrobbler.com/2.0/');
		url.searchParams.set('method', 'user.getrecenttracks');
		url.searchParams.set('user', username);
		url.searchParams.set('api_key', apiKey);
		url.searchParams.set('format', 'json');
		url.searchParams.set('limit', '200');
		url.searchParams.set('page', String(page));

		const res = await fetch(url.href, {
			headers: { 'User-Agent': 'FediScrobble/0.3.0 (https://fediscrobble.app)' },
			signal: AbortSignal.timeout(12000)
		});

		if (!res.ok) {
			throw new Error(`Last.fm API returned HTTP ${res.status}`);
		}

		const data = (await res.json()) as {
			error?: number;
			message?: string;
			recenttracks?: {
				track?: Array<{
					name?: string;
					mbid?: string;
					artist?: { '#text'?: string };
					album?: { '#text'?: string; mbid?: string };
					date?: { uts?: string };
					'@attr'?: { nowplaying?: string };
				}>;
				'@attr'?: { totalPages?: string };
			};
		};

		if (data.error) {
			throw new Error(`Last.fm API error: ${data.message || data.error}`);
		}

		const rawTrackField = data.recenttracks?.track;
		const tracks = Array.isArray(rawTrackField)
			? rawTrackField
			: rawTrackField
				? [rawTrackField]
				: [];
		for (const item of tracks) {
			if (item['@attr']?.nowplaying === 'true') continue;
			const artistName = item.artist?.['#text']?.trim() || '';
			const trackName = item.name?.trim() || '';
			const albumName = item.album?.['#text']?.trim() || '';
			const listenedAt = parseTimestamp(item.date?.uts);
			if (!artistName || !trackName || !listenedAt) continue;

			entries.push({
				artistName,
				albumName,
				trackName,
				listenedAt,
				releaseMbid: item.album?.mbid?.trim() || null,
				recordingMbid: item.mbid?.trim() || null
			});
		}

		const totalPages = Number.parseInt(data.recenttracks?.['@attr']?.totalPages || '1', 10);
		if (page >= totalPages || tracks.length === 0) {
			break;
		}
	}

	return entries;
}

export async function importLastFmEntries(
	actorId: string,
	entries: LastFmTrackEntry[],
	visibility: ScrobbleVisibility = 'public'
): Promise<{ parsed: number; imported: number; duplicates: number }> {
	let imported = 0;
	let duplicates = 0;

	for (const entry of entries) {
		const res = await recordScrobble(actorId, {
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
		});
		if (res.status === 'recorded') {
			imported += 1;
		} else {
			duplicates += 1;
		}
	}

	return {
		parsed: entries.length,
		imported,
		duplicates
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
		listens: rows.map(({ scrobble, mbid }) => ({
			listened_at: Math.floor(scrobble.listenedAt.getTime() / 1000),
			track_metadata: {
				artist_name: scrobble.artistName,
				track_name: scrobble.trackName,
				...(scrobble.albumName ? { release_name: scrobble.albumName } : {}),
				additional_info: {
					...(scrobble.durationMs ? { duration_ms: scrobble.durationMs } : {}),
					...(mbid ? { release_mbid: mbid } : {}),
					...(scrobble.recordingMbid ? { recording_mbid: scrobble.recordingMbid } : {}),
					submission_client: scrobble.source,
					fediscrobble_visibility: scrobble.visibility
				}
			}
		}))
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
