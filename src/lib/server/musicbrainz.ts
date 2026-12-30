import { ARTWORK_USER_AGENT, normalizeArtworkUrl, waitMusicBrainzRateLimit } from './metadata';
import { readBoundedJson, safePublicFetch } from './url';

export type MusicBrainzSearchType = 'recording' | 'release' | 'release-group' | 'artist';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i;
const MB_URL_RE =
	/^https:\/\/(?:www\.)?musicbrainz\.org\/(recording|release|release-group|artist)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#].*)?$/i;

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

interface CacheEntry<T> {
	expiresAt: number;
	value: T;
}

const mbSearchCache = new Map<string, CacheEntry<MusicBrainzSearchResponse>>();
const mbLookupCache = new Map<string, CacheEntry<MusicBrainzLookupResponse>>();

function getCached<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
	const entry = map.get(key);
	if (!entry) return null;
	if (Date.now() > entry.expiresAt) {
		map.delete(key);
		return null;
	}
	map.delete(key);
	map.set(key, entry);
	return entry.value;
}

function setCached<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
	if (map.has(key)) {
		map.delete(key);
	} else if (map.size >= MAX_CACHE_ENTRIES) {
		const oldest = map.keys().next().value;
		if (oldest !== undefined) map.delete(oldest);
	}
	map.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

export function clearMusicBrainzCacheForTest(): void {
	mbSearchCache.clear();
	mbLookupCache.clear();
}

export interface MusicBrainzArtistCredit {
	name: string;
	mbid: string | null;
}

export interface MusicBrainzSearchItem {
	mbid: string;
	title: string;
	artist: string;
	artists: MusicBrainzArtistCredit[];
	release_name: string | null;
	release_mbid: string | null;
	release_group_mbid: string | null;
	release_year: number | null;
	duration_ms: number | null;
	isrc: string | null;
	cover_url: string | null;
	score: number | null;
}

export interface MusicBrainzSearchResponse {
	type: MusicBrainzSearchType;
	items: MusicBrainzSearchItem[];
}

export interface MusicBrainzReleaseOption {
	mbid: string;
	title: string;
	date: string | null;
	country: string | null;
	track_count: number | null;
	cover_url: string | null;
	format?: string | null;
}

export interface MusicBrainzTrack {
	position: number;
	number: string;
	title: string;
	artist: string;
	artists: MusicBrainzArtistCredit[];
	duration_ms: number | null;
	recording_mbid: string | null;
	track_mbid: string | null;
	isrc: string | null;
}

export interface MusicBrainzMedium {
	position: number;
	format: string | null;
	title: string | null;
	track_count: number;
	tracks: MusicBrainzTrack[];
}

export interface MusicBrainzLookupResponse {
	type: MusicBrainzSearchType;
	mbid: string;
	title: string;
	artist: string;
	artists: MusicBrainzArtistCredit[];
	duration_ms: number | null;
	isrc: string | null;
	release_group_mbid: string | null;
	cover_url: string | null;
	releases?: MusicBrainzReleaseOption[];
	media?: MusicBrainzMedium[];
}

export class MusicBrainzError extends Error {
	readonly status: number;

	constructor(message: string, status = 400) {
		super(message);
		this.name = 'MusicBrainzError';
		this.status = status;
	}
}

export function parseMusicBrainzSearchType(
	raw: string | null | undefined
): MusicBrainzSearchType | null {
	if (raw === 'recording' || raw === 'release' || raw === 'release-group' || raw === 'artist') {
		return raw;
	}
	return null;
}

export function parseMusicBrainzUrl(
	rawUrl: string
): { type: MusicBrainzSearchType; mbid: string } | null {
	const match = MB_URL_RE.exec(rawUrl.trim());
	if (!match) return null;
	return {
		type: match[1].toLowerCase() as MusicBrainzSearchType,
		mbid: match[2].toLowerCase()
	};
}

export function normalizeIsrc(raw: string | null | undefined): string | null {
	if (!raw || typeof raw !== 'string') return null;
	const cleaned = raw.trim().replace(/[-\s]/g, '').toUpperCase();
	return ISRC_RE.test(cleaned) ? cleaned : null;
}

export function normalizeMbid(raw: string | null | undefined): string | null {
	if (!raw || typeof raw !== 'string') return null;
	const trimmed = raw.trim().toLowerCase();
	return UUID_RE.test(trimmed) ? trimmed : null;
}

interface MbArtistCreditRaw {
	name?: string;
	joinphrase?: string;
	artist?: { id?: string; name?: string };
}

function parseArtistCredits(credits?: MbArtistCreditRaw[]): {
	joined: string;
	artists: MusicBrainzArtistCredit[];
} {
	if (!Array.isArray(credits) || credits.length === 0) {
		return { joined: '', artists: [] };
	}
	const joined = credits
		.map((c) => `${c.name ?? c.artist?.name ?? ''}${c.joinphrase ?? ''}`)
		.join('')
		.trim();
	const artists: MusicBrainzArtistCredit[] = [];
	for (const c of credits) {
		const name = (c.name ?? c.artist?.name ?? '').trim();
		if (!name) continue;
		artists.push({
			name,
			mbid: normalizeMbid(c.artist?.id)
		});
	}
	return { joined, artists };
}

function extractYear(dateStr?: string | null): number | null {
	const match = dateStr?.match(/^(\d{4})/);
	return match ? Number.parseInt(match[1], 10) : null;
}

function escapeLucenePhrase(raw: string): string {
	return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').trim();
}

function caaThumb(
	kind: 'release' | 'release-group',
	mbid: string | null | undefined
): string | null {
	const clean = normalizeMbid(mbid);
	if (!clean) return null;
	return normalizeArtworkUrl(`https://coverartarchive.org/${kind}/${clean}/front-250`);
}

async function fetchMusicBrainzJson<T>(url: string, maxBytes = 1_048_576): Promise<T> {
	await waitMusicBrainzRateLimit();
	let res: Response;
	try {
		res = await safePublicFetch(
			url,
			{
				headers: {
					'User-Agent': ARTWORK_USER_AGENT,
					Accept: 'application/json'
				},
				signal: AbortSignal.timeout(8000)
			},
			2
		);
	} catch (err) {
		throw new MusicBrainzError(
			`MusicBrainz could not be reached: ${err instanceof Error ? err.message : 'network error'}`,
			502
		);
	}

	if (res.status === 404) {
		throw new MusicBrainzError('MusicBrainz record not found.', 404);
	}
	if (res.status === 429 || res.status >= 500) {
		throw new MusicBrainzError('MusicBrainz is temporarily unavailable. Try again shortly.', 503);
	}
	if (!res.ok) {
		throw new MusicBrainzError(`MusicBrainz returned HTTP ${res.status}.`, 502);
	}

	try {
		return await readBoundedJson<T>(res, maxBytes);
	} catch {
		throw new MusicBrainzError('MusicBrainz response was invalid or too large', 502);
	}
}

export async function searchMusicBrainz(params: {
	type: MusicBrainzSearchType;
	query: string;
	artist?: string | null;
	limit?: number;
}): Promise<MusicBrainzSearchResponse> {
	const query = params.query.trim().slice(0, 200);
	const artist = params.artist?.trim().slice(0, 200) ?? '';
	if (!query) {
		throw new MusicBrainzError('Search query "q" is required.', 400);
	}
	const limit = Math.min(25, Math.max(1, Math.floor(params.limit ?? 10)));

	const cacheKey = `${params.type}::${query.toLowerCase()}::${artist.toLowerCase()}::${limit}`;
	const cached = getCached(mbSearchCache, cacheKey);
	if (cached) return cached;

	let lucene: string;
	if (params.type === 'recording') {
		lucene = artist
			? `recording:"${escapeLucenePhrase(query)}" AND artist:"${escapeLucenePhrase(artist)}"`
			: `"${escapeLucenePhrase(query)}"`;
	} else if (params.type === 'release') {
		lucene = artist
			? `release:"${escapeLucenePhrase(query)}" AND artist:"${escapeLucenePhrase(artist)}"`
			: `release:"${escapeLucenePhrase(query)}"`;
	} else if (params.type === 'release-group') {
		lucene = artist
			? `releasegroup:"${escapeLucenePhrase(query)}" AND artist:"${escapeLucenePhrase(artist)}"`
			: `releasegroup:"${escapeLucenePhrase(query)}"`;
	} else {
		lucene = `artist:"${escapeLucenePhrase(query)}"`;
	}

	const url = `https://musicbrainz.org/ws/2/${params.type}/?query=${encodeURIComponent(lucene)}&fmt=json&limit=${limit}`;
	const items: MusicBrainzSearchItem[] = [];

	if (params.type === 'recording') {
		const data = await fetchMusicBrainzJson<{
			recordings?: Array<{
				id?: string;
				title?: string;
				score?: number;
				length?: number;
				isrcs?: string[];
				'artist-credit'?: MbArtistCreditRaw[];
				releases?: Array<{
					id?: string;
					title?: string;
					date?: string;
					'release-group'?: { id?: string; 'first-release-date'?: string };
				}>;
			}>;
		}>(url);

		for (const rec of data.recordings ?? []) {
			const mbid = normalizeMbid(rec.id);
			if (!mbid || !rec.title) continue;
			const { joined, artists } = parseArtistCredits(rec['artist-credit']);
			const rel = rec.releases?.[0];
			const relMbid = normalizeMbid(rel?.id);
			const rgMbid = normalizeMbid(rel?.['release-group']?.id);
			items.push({
				mbid,
				title: rec.title,
				artist: joined || artists[0]?.name || '',
				artists,
				release_name: rel?.title ?? null,
				release_mbid: relMbid,
				release_group_mbid: rgMbid,
				release_year:
					extractYear(rel?.date) ?? extractYear(rel?.['release-group']?.['first-release-date']),
				duration_ms:
					typeof rec.length === 'number' && Number.isFinite(rec.length) && rec.length > 0
						? Math.round(rec.length)
						: null,
				isrc: normalizeIsrc(rec.isrcs?.[0]) ?? null,
				cover_url: caaThumb('release', relMbid) ?? caaThumb('release-group', rgMbid),
				score: typeof rec.score === 'number' ? rec.score : null
			});
		}
	} else if (params.type === 'release') {
		const data = await fetchMusicBrainzJson<{
			releases?: Array<{
				id?: string;
				title?: string;
				date?: string;
				score?: number;
				'artist-credit'?: MbArtistCreditRaw[];
				'release-group'?: { id?: string; 'first-release-date'?: string };
			}>;
		}>(url);

		for (const rel of data.releases ?? []) {
			const mbid = normalizeMbid(rel.id);
			if (!mbid || !rel.title) continue;
			const { joined, artists } = parseArtistCredits(rel['artist-credit']);
			const rgMbid = normalizeMbid(rel['release-group']?.id);
			items.push({
				mbid,
				title: rel.title,
				artist: joined || artists[0]?.name || '',
				artists,
				release_name: rel.title,
				release_mbid: mbid,
				release_group_mbid: rgMbid,
				release_year:
					extractYear(rel.date) ?? extractYear(rel['release-group']?.['first-release-date']),
				duration_ms: null,
				isrc: null,
				cover_url: caaThumb('release', mbid) ?? caaThumb('release-group', rgMbid),
				score: typeof rel.score === 'number' ? rel.score : null
			});
		}
	} else if (params.type === 'release-group') {
		const data = await fetchMusicBrainzJson<{
			'release-groups'?: Array<{
				id?: string;
				title?: string;
				'first-release-date'?: string;
				score?: number;
				'artist-credit'?: MbArtistCreditRaw[];
			}>;
		}>(url);

		for (const rg of data['release-groups'] ?? []) {
			const mbid = normalizeMbid(rg.id);
			if (!mbid || !rg.title) continue;
			const { joined, artists } = parseArtistCredits(rg['artist-credit']);
			items.push({
				mbid,
				title: rg.title,
				artist: joined || artists[0]?.name || '',
				artists,
				release_name: rg.title,
				release_mbid: null,
				release_group_mbid: mbid,
				release_year: extractYear(rg['first-release-date']),
				duration_ms: null,
				isrc: null,
				cover_url: caaThumb('release-group', mbid),
				score: typeof rg.score === 'number' ? rg.score : null
			});
		}
	} else {
		const data = await fetchMusicBrainzJson<{
			artists?: Array<{
				id?: string;
				name?: string;
				score?: number;
			}>;
		}>(url);

		for (const art of data.artists ?? []) {
			const mbid = normalizeMbid(art.id);
			if (!mbid || !art.name) continue;
			items.push({
				mbid,
				title: art.name,
				artist: art.name,
				artists: [{ name: art.name, mbid }],
				release_name: null,
				release_mbid: null,
				release_group_mbid: null,
				release_year: null,
				duration_ms: null,
				isrc: null,
				cover_url: null,
				score: typeof art.score === 'number' ? art.score : null
			});
		}
	}

	const response: MusicBrainzSearchResponse = { type: params.type, items };
	setCached(mbSearchCache, cacheKey, response);
	return response;
}

function mapReleasesList(
	rawReleases:
		| Array<{
				id?: string;
				title?: string;
				date?: string;
				country?: string;
				'track-count'?: number;
				media?: Array<{ 'track-count'?: number }>;
		  }>
		| undefined
): MusicBrainzReleaseOption[] {
	if (!Array.isArray(rawReleases)) return [];
	const out: MusicBrainzReleaseOption[] = [];
	for (const r of rawReleases.slice(0, 25)) {
		const mbid = normalizeMbid(r.id);
		if (!mbid || !r.title) continue;
		const trackCount =
			typeof r['track-count'] === 'number'
				? r['track-count']
				: Array.isArray(r.media)
					? r.media.reduce((sum, m) => sum + (m['track-count'] ?? 0), 0) || null
					: null;
		out.push({
			mbid,
			title: r.title,
			date: r.date ?? null,
			country: r.country ?? null,
			track_count: trackCount,
			cover_url: caaThumb('release', mbid)
		});
	}
	return out;
}

export async function lookupMusicBrainz(params: {
	mbid?: string | null;
	type?: MusicBrainzSearchType | null;
	isrc?: string | null;
	url?: string | null;
}): Promise<MusicBrainzLookupResponse> {
	let targetType = params.type ?? null;
	let targetMbid = params.mbid ? normalizeMbid(params.mbid) : null;
	const targetIsrc = params.isrc ? normalizeIsrc(params.isrc) : null;

	if (params.url?.trim()) {
		const parsed = parseMusicBrainzUrl(params.url);
		if (!parsed) {
			throw new MusicBrainzError(
				'URL must be a valid https://musicbrainz.org/(recording|release|release-group|artist)/<uuid> link.',
				400
			);
		}
		targetType = parsed.type;
		targetMbid = parsed.mbid;
	} else if (params.isrc?.trim()) {
		if (!targetIsrc) {
			throw new MusicBrainzError('ISRC must be a 12-character code such as GBBPW9800012.', 400);
		}
	} else if (params.mbid?.trim()) {
		if (!targetMbid) {
			throw new MusicBrainzError('MBID must be a valid UUID.', 400);
		}
		if (!targetType) {
			targetType = 'recording';
		}
	} else {
		throw new MusicBrainzError('Provide a MusicBrainz URL, MBID, or ISRC.', 400);
	}

	const cacheKey = targetIsrc ? `isrc::${targetIsrc}` : `${targetType}::${targetMbid ?? ''}`;
	const cached = getCached(mbLookupCache, cacheKey);
	if (cached) return cached;

	let result: MusicBrainzLookupResponse;

	if (targetIsrc) {
		const apiUrl = `https://musicbrainz.org/ws/2/isrc/${encodeURIComponent(targetIsrc)}?inc=artists+releases&fmt=json`;
		const data = await fetchMusicBrainzJson<{
			recordings?: Array<{
				id?: string;
				title?: string;
				length?: number;
				'artist-credit'?: MbArtistCreditRaw[];
				releases?: Array<{
					id?: string;
					title?: string;
					date?: string;
					country?: string;
					'track-count'?: number;
					media?: Array<{ 'track-count'?: number }>;
				}>;
			}>;
		}>(apiUrl);
		const rec = data.recordings?.[0];
		const recMbid = normalizeMbid(rec?.id);
		if (!rec || !recMbid || !rec.title) {
			throw new MusicBrainzError(`No recording found for ISRC ${targetIsrc}.`, 404);
		}
		const { joined, artists } = parseArtistCredits(rec['artist-credit']);
		const releasesList = mapReleasesList(rec.releases);
		result = {
			type: 'recording',
			mbid: recMbid,
			title: rec.title,
			artist: joined || artists[0]?.name || '',
			artists,
			duration_ms:
				typeof rec.length === 'number' && Number.isFinite(rec.length) && rec.length > 0
					? Math.round(rec.length)
					: null,
			isrc: targetIsrc,
			release_group_mbid: null,
			cover_url: releasesList[0]?.cover_url ?? null,
			releases: releasesList
		};
	} else if (targetType === 'recording') {
		const apiUrl = `https://musicbrainz.org/ws/2/recording/${encodeURIComponent(targetMbid!)}?inc=artists+releases+isrcs&fmt=json`;
		const rec = await fetchMusicBrainzJson<{
			id?: string;
			title?: string;
			length?: number;
			isrcs?: string[];
			'artist-credit'?: MbArtistCreditRaw[];
			releases?: Array<{
				id?: string;
				title?: string;
				date?: string;
				country?: string;
				'track-count'?: number;
				media?: Array<{ 'track-count'?: number }>;
			}>;
		}>(apiUrl);
		const recMbid = normalizeMbid(rec.id) ?? targetMbid!;
		if (!rec.title) {
			throw new MusicBrainzError('Recording not found.', 404);
		}
		const { joined, artists } = parseArtistCredits(rec['artist-credit']);
		const releasesList = mapReleasesList(rec.releases);
		result = {
			type: 'recording',
			mbid: recMbid,
			title: rec.title,
			artist: joined || artists[0]?.name || '',
			artists,
			duration_ms:
				typeof rec.length === 'number' && Number.isFinite(rec.length) && rec.length > 0
					? Math.round(rec.length)
					: null,
			isrc: normalizeIsrc(rec.isrcs?.[0]) ?? null,
			release_group_mbid: null,
			cover_url: releasesList[0]?.cover_url ?? null,
			releases: releasesList
		};
	} else if (targetType === 'release-group') {
		const apiUrl = `https://musicbrainz.org/ws/2/release-group/${encodeURIComponent(targetMbid!)}?inc=artists+releases&fmt=json`;
		const rg = await fetchMusicBrainzJson<{
			id?: string;
			title?: string;
			'artist-credit'?: MbArtistCreditRaw[];
			releases?: Array<{
				id?: string;
				title?: string;
				date?: string;
				country?: string;
				'track-count'?: number;
				media?: Array<{ 'track-count'?: number }>;
			}>;
		}>(apiUrl);
		const rgMbid = normalizeMbid(rg.id) ?? targetMbid!;
		if (!rg.title) {
			throw new MusicBrainzError('Release group not found.', 404);
		}
		const { joined, artists } = parseArtistCredits(rg['artist-credit']);
		const releasesList = mapReleasesList(rg.releases);
		result = {
			type: 'release-group',
			mbid: rgMbid,
			title: rg.title,
			artist: joined || artists[0]?.name || '',
			artists,
			duration_ms: null,
			isrc: null,
			release_group_mbid: rgMbid,
			cover_url: caaThumb('release-group', rgMbid) ?? releasesList[0]?.cover_url ?? null,
			releases: releasesList
		};
	} else if (targetType === 'release') {
		const apiUrl = `https://musicbrainz.org/ws/2/release/${encodeURIComponent(targetMbid!)}?inc=artists+release-groups+recordings+isrcs&fmt=json`;
		const rel = await fetchMusicBrainzJson<{
			id?: string;
			title?: string;
			date?: string;
			country?: string;
			'artist-credit'?: MbArtistCreditRaw[];
			'release-group'?: { id?: string };
			media?: Array<{
				position?: number;
				format?: string | null;
				title?: string | null;
				'track-count'?: number;
				tracks?: Array<{
					id?: string;
					position?: number;
					number?: string;
					title?: string;
					length?: number | null;
					'artist-credit'?: MbArtistCreditRaw[];
					recording?: {
						id?: string;
						title?: string;
						length?: number | null;
						isrcs?: string[];
						'artist-credit'?: MbArtistCreditRaw[];
					};
				}>;
			}>;
		}>(apiUrl, 3_145_728);
		const relMbid = normalizeMbid(rel.id) ?? targetMbid!;
		if (!rel.title) {
			throw new MusicBrainzError('Release not found.', 404);
		}
		const { joined, artists } = parseArtistCredits(rel['artist-credit']);
		const releaseArtist = joined || artists[0]?.name || '';
		const rgMbid = normalizeMbid(rel['release-group']?.id);
		const coverUrl = caaThumb('release', relMbid) ?? caaThumb('release-group', rgMbid);

		const media: MusicBrainzMedium[] = [];
		const usedDiscPositions = new Set<number>();
		const rawMedia = Array.isArray(rel.media) ? [...rel.media] : [];
		rawMedia.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

		for (let mIdx = 0; mIdx < rawMedia.length; mIdx += 1) {
			const m = rawMedia[mIdx];
			let discPosition =
				typeof m.position === 'number' && Number.isFinite(m.position) && m.position > 0
					? Math.floor(m.position)
					: mIdx + 1;
			while (usedDiscPositions.has(discPosition)) {
				discPosition += 1;
			}
			usedDiscPositions.add(discPosition);
			const rawTracks = Array.isArray(m.tracks) ? [...m.tracks] : [];
			rawTracks.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

			const tracks: MusicBrainzTrack[] = [];
			for (let tIdx = 0; tIdx < rawTracks.length; tIdx += 1) {
				const t = rawTracks[tIdx];
				const trackTitle = (t.title ?? t.recording?.title ?? '').trim();
				if (!trackTitle) continue;
				const trackPosition =
					typeof t.position === 'number' && Number.isFinite(t.position) && t.position > 0
						? Math.floor(t.position)
						: tIdx + 1;
				const trackNumber = t.number?.trim() || String(trackPosition);

				const trackCredit = parseArtistCredits(t['artist-credit']);
				const recCredit =
					trackCredit.artists.length > 0
						? trackCredit
						: parseArtistCredits(t.recording?.['artist-credit']);
				const finalArtists = recCredit.artists.length > 0 ? recCredit.artists : artists;
				const finalArtist = recCredit.joined || recCredit.artists[0]?.name || releaseArtist;

				const rawLen =
					typeof t.length === 'number' && Number.isFinite(t.length) && t.length > 0
						? t.length
						: typeof t.recording?.length === 'number' &&
							  Number.isFinite(t.recording.length) &&
							  t.recording.length > 0
							? t.recording.length
							: null;

				tracks.push({
					position: trackPosition,
					number: trackNumber,
					title: trackTitle,
					artist: finalArtist,
					artists: finalArtists,
					duration_ms: rawLen !== null ? Math.round(rawLen) : null,
					recording_mbid: normalizeMbid(t.recording?.id),
					track_mbid: normalizeMbid(t.id),
					isrc: normalizeIsrc(t.recording?.isrcs?.[0]) ?? null
				});
			}

			const discTrackCount =
				tracks.length > 0
					? tracks.length
					: typeof m['track-count'] === 'number' && Number.isFinite(m['track-count'])
						? Math.max(0, Math.floor(m['track-count']))
						: 0;

			media.push({
				position: discPosition,
				format: m.format?.trim() || null,
				title: m.title?.trim() || null,
				track_count: discTrackCount,
				tracks
			});
		}

		const totalTrackCount = media.reduce((sum, m) => sum + m.track_count, 0);
		const firstFormat = media.find((m) => m.format)?.format ?? null;
		const releaseFormat =
			media.length > 1 && firstFormat && media.every((m) => !m.format || m.format === firstFormat)
				? `${media.length}x${firstFormat}`
				: firstFormat;

		result = {
			type: 'release',
			mbid: relMbid,
			title: rel.title,
			artist: releaseArtist,
			artists,
			duration_ms: null,
			isrc: null,
			release_group_mbid: rgMbid,
			cover_url: coverUrl,
			releases: [
				{
					mbid: relMbid,
					title: rel.title,
					date: rel.date ?? null,
					country: rel.country ?? null,
					track_count: totalTrackCount > 0 ? totalTrackCount : null,
					cover_url: coverUrl,
					format: releaseFormat
				}
			],
			media
		};
	} else {
		const apiUrl = `https://musicbrainz.org/ws/2/artist/${encodeURIComponent(targetMbid!)}?fmt=json`;
		const art = await fetchMusicBrainzJson<{
			id?: string;
			name?: string;
		}>(apiUrl);
		const artMbid = normalizeMbid(art.id) ?? targetMbid!;
		if (!art.name) {
			throw new MusicBrainzError('Artist not found.', 404);
		}
		result = {
			type: 'artist',
			mbid: artMbid,
			title: art.name,
			artist: art.name,
			artists: [{ name: art.name, mbid: artMbid }],
			duration_ms: null,
			isrc: null,
			release_group_mbid: null,
			cover_url: null
		};
	}

	setCached(mbLookupCache, cacheKey, result);
	return result;
}
