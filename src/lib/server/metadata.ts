import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { db } from './db';
import { nowPlaying, releases, rotationItems, scrobbles } from './db/schema';

const BRACKET_GROUP_RE = /\s*[([][^()[\]]+[)\]]/g;
const EDITION_KEYWORD_RE =
	/\b(?:remaster(?:ed)?|deluxe|expanded|anniversary|bonus|explicit|clean|edition|mono|stereo)\b/i;
const DASH_EDITION_RE =
	/\s*-\s*(?:\d{4}\s+)?(?:remaster(?:ed)?|deluxe|expanded|anniversary|bonus\s+track|explicit|single|ep)\b.*$/i;

const SEARCH_BRACKET_KEYWORD_RE =
	/\b(?:remaster(?:ed)?|deluxe|expanded|anniversary|bonus|explicit|clean|edition|version|mono|stereo|live|ep|single|lp|soundtrack|ost|original\s+(?:motion\s+picture\s+)?soundtrack|complete|collector'?s|special|standard|reissue)\b/i;
const TRAILING_RELEASE_TYPE_RE = /\s+(?:EP|Single)$/;

const FEAT_BRACKET_RE = /\s*[([][^()[\]]*\b(?:feat\.?|ft\.?|featuring)\b[^()[\]]*[)\]]/gi;
const FEAT_INLINE_RE = /\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i;

export const ARTWORK_USER_AGENT = 'FediScrobble/0.4.0 (https://fediscrobble.app)';
const ALLOWED_HTTPS_UPGRADE_HOST_RE =
	/^http:\/\/(?:[\w-]+\.)?(?:coverartarchive\.org|archive\.org|dzcdn\.net|deezer\.com|mzstatic\.com)\//i;
const DEEZER_PLACEHOLDER_COVER_RE = /\/images\/cover\/(?:\/|d41d8cd98f00b204e9800998ecf8427e\/)/i;

export const ARTWORK_RESOLVER_VERSION = 2;

const TRANSIENT_RETRY_BACKOFFS_MS = [
	15 * 60 * 1000, // 15 minutes
	2 * 60 * 60 * 1000, // 2 hours
	12 * 60 * 60 * 1000, // 12 hours
	24 * 60 * 60 * 1000 // 24 hours
] as const;

const NOT_FOUND_RETRY_BACKOFFS_MS = [
	3 * 24 * 60 * 60 * 1000, // 3 days
	14 * 24 * 60 * 60 * 1000, // 14 days
	30 * 24 * 60 * 60 * 1000 // 30 days
] as const;

const LEGACY_ARTWORK_RETRY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PENDING_ARTWORK_LOOKUPS = 150;

export type ArtworkSource =
	| 'caa-release'
	| 'caa-release-group'
	| 'deezer-album'
	| 'deezer-track'
	| 'itunes-album'
	| 'itunes-song';

export interface ReleaseArtworkMeta {
	artworkResolverVersion?: number;
	artworkSource?: ArtworkSource;
	artworkAttempts?: number;
	artworkLastError?: 'transient' | 'not_found' | null;
	artworkNextRetryAt?: number | null;
	releaseGroupMbid?: string | null;
	[key: string]: unknown;
}

export function stripEditionSuffixes(raw: string): string {
	const bounded = raw
		.trim()
		.slice(0, 500)
		.replace(/（/g, '(')
		.replace(/）/g, ')')
		.replace(/【/g, '[')
		.replace(/】/g, ']');
	const withoutBrackets = bounded.replace(BRACKET_GROUP_RE, (match) =>
		EDITION_KEYWORD_RE.test(match) ? '' : match
	);
	return withoutBrackets.replace(DASH_EDITION_RE, '').replace(/\s+/g, ' ').trim();
}

export function cleanAlbumForArtworkSearch(raw: string): string {
	const base = stripEditionSuffixes(raw);
	const withoutSearchBrackets = base.replace(BRACKET_GROUP_RE, (match) =>
		SEARCH_BRACKET_KEYWORD_RE.test(match) ? '' : match
	);
	let cleaned = withoutSearchBrackets.replace(DASH_EDITION_RE, '').replace(/\s+/g, ' ').trim();
	if (cleaned.length > 4) {
		const withoutTrailingType = cleaned.replace(TRAILING_RELEASE_TYPE_RE, '').trim();
		if (withoutTrailingType.length >= 2) {
			cleaned = withoutTrailingType;
		}
	}
	return cleaned || base || raw.trim();
}

export function extractPrimaryArtist(raw: string): string {
	const trimmed = raw.trim().slice(0, 300);
	if (!trimmed) return '';

	const withoutFeat = trimmed
		.replace(FEAT_BRACKET_RE, '')
		.replace(FEAT_INLINE_RE, '')
		.replace(/\s+/g, ' ')
		.trim();

	// Split comma-separated collaborations like "Courtney Barnett, Kurt Vile"
	// while preserving names like "Tyler, The Creator"
	const commaIdx = withoutFeat.indexOf(', ');
	if (commaIdx > 0) {
		const afterComma = withoutFeat.slice(commaIdx + 2).trim();
		if (!/^the\b/i.test(afterComma)) {
			const first = withoutFeat.slice(0, commaIdx).trim();
			if (first.length >= 2) return first;
		}
	}

	const collabMatch = withoutFeat.match(/^(.+?)\s+(?:&|\/|;|x|×)\s+.+$/i);
	if (collabMatch?.[1] && collabMatch[1].trim().length >= 2) {
		return collabMatch[1].trim();
	}

	return withoutFeat || trimmed;
}

export function normalizeKeyPart(raw: string): string {
	const stripped = stripEditionSuffixes(raw);
	const unicodeClean = stripped
		.normalize('NFKC')
		.toLowerCase()
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.normalize('NFC')
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
		.trim();

	if (unicodeClean.length > 0) {
		return unicodeClean;
	}
	// Preserve distinct punctuation/symbol-only artist or track names (e.g. "!!!")
	return stripped.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function normalizeTrackKey(artist: string, track: string): string {
	return `${normalizeKeyPart(artist)}::${normalizeKeyPart(track)}`;
}

export function normalizeAlbumKey(artist: string, album: string): string {
	return `${normalizeKeyPart(artist)}::${normalizeKeyPart(album)}`;
}

export function normalizeArtworkUrl(rawUrl: string | null | undefined): string | null {
	if (!rawUrl || typeof rawUrl !== 'string') return null;
	let trimmed = rawUrl.trim();
	if (!trimmed) return null;

	if (ALLOWED_HTTPS_UPGRADE_HOST_RE.test(trimmed)) {
		trimmed = `https://${trimmed.slice('http://'.length)}`;
	}

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return null;
	}

	// CSP img-src only allows https: for external images
	if (parsed.protocol !== 'https:') return null;
	if (DEEZER_PLACEHOLDER_COVER_RE.test(parsed.pathname)) return null;

	return parsed.href;
}

function normalizeForMatch(raw: string, isAlbum: boolean): string {
	return normalizeKeyPart(isAlbum ? cleanAlbumForArtworkSearch(raw) : raw);
}

function tokenizeNormalized(norm: string): string[] {
	return norm.split(/\s+/).filter(Boolean);
}

function computeTextSimilarity(a: string, b: string): number {
	if (!a || !b) return 0;
	if (a === b) return 1;

	// Prefix match on whole word boundary (e.g. "gemini" vs "gemini bonus tracks")
	const shorter = a.length <= b.length ? a : b;
	const longer = a.length <= b.length ? b : a;
	if (
		shorter.length >= 4 &&
		longer.startsWith(`${shorter} `) &&
		shorter.length / longer.length >= 0.45
	) {
		return 0.88;
	}

	const tokensA = new Set(tokenizeNormalized(a));
	const tokensB = new Set(tokenizeNormalized(b));
	if (tokensA.size === 0 || tokensB.size === 0) return 0;

	let overlap = 0;
	for (const token of tokensA) {
		if (tokensB.has(token)) overlap += 1;
	}
	if (overlap === 0) return 0;

	const maxSize = Math.max(tokensA.size, tokensB.size);
	const minSize = Math.min(tokensA.size, tokensB.size);
	const jaccardLike = overlap / maxSize;
	// If all tokens of the shorter string appear in the longer string and sizes are reasonably close
	if (overlap === minSize && minSize / maxSize >= 0.6) {
		return Math.max(jaccardLike, 0.8);
	}
	return jaccardLike;
}

function scoreArtistMatch(candidateArtist: string, targetArtist: string): number {
	const candNorm = normalizeForMatch(candidateArtist, false);
	const targetNorm = normalizeForMatch(targetArtist, false);
	if (!candNorm || !targetNorm) return 0;

	// Reject "Various Artists" compilations unless the user explicitly searched for it
	if (candNorm === 'various artists' && targetNorm !== 'various artists') {
		return 0;
	}

	let best = computeTextSimilarity(candNorm, targetNorm);

	const targetPrimary = normalizeForMatch(extractPrimaryArtist(targetArtist), false);
	const candPrimary = normalizeForMatch(extractPrimaryArtist(candidateArtist), false);

	if (targetPrimary && targetPrimary !== targetNorm) {
		if (candNorm === targetPrimary || candPrimary === targetPrimary) {
			best = Math.max(best, 0.85);
		}
	}
	if (candPrimary && candPrimary !== candNorm && candPrimary === targetNorm) {
		best = Math.max(best, 0.85);
	}

	return best;
}

export function scoreAlbumCandidate(params: {
	candidateArtist?: string | null;
	candidateAlbum?: string | null;
	targetArtist: string;
	targetAlbum: string;
}): number {
	if (!params.candidateArtist || !params.candidateAlbum) return 0;

	const artistScore = scoreArtistMatch(params.candidateArtist, params.targetArtist);
	if (artistScore < 0.6) return 0;

	const candAlbumNorm = normalizeForMatch(params.candidateAlbum, true);
	const targetAlbumNorm = normalizeForMatch(params.targetAlbum, true);
	const albumScore = computeTextSimilarity(candAlbumNorm, targetAlbumNorm);
	if (albumScore < 0.7) return 0;

	// Require stricter album match when artist only matched via primary-artist split
	if (artistScore < 0.9 && albumScore < 0.85) return 0;

	return artistScore * 0.45 + albumScore * 0.55;
}

function scoreTrackCandidate(params: {
	candidateArtist?: string | null;
	candidateTrack?: string | null;
	candidateAlbum?: string | null;
	targetArtist: string;
	targetAlbum?: string | null;
	targetTrack?: string | null;
}): number {
	if (!params.candidateArtist) return 0;
	const artistScore = scoreArtistMatch(params.candidateArtist, params.targetArtist);
	if (artistScore < 0.65) return 0;

	let titleScore = 0;
	if (params.targetAlbum && params.candidateAlbum) {
		titleScore = Math.max(
			titleScore,
			computeTextSimilarity(
				normalizeForMatch(params.candidateAlbum, true),
				normalizeForMatch(params.targetAlbum, true)
			)
		);
	}
	if (params.targetAlbum && params.candidateTrack) {
		// Singles frequently share the same title as their release_name
		titleScore = Math.max(
			titleScore,
			computeTextSimilarity(
				normalizeForMatch(params.candidateTrack, true),
				normalizeForMatch(params.targetAlbum, true)
			)
		);
	}
	if (params.targetTrack && params.candidateTrack) {
		titleScore = Math.max(
			titleScore,
			computeTextSimilarity(
				normalizeForMatch(params.candidateTrack, true),
				normalizeForMatch(params.targetTrack, true)
			)
		);
	}

	if (titleScore < 0.75) return 0;
	if (artistScore < 0.9 && titleScore < 0.85) return 0;

	return artistScore * 0.45 + titleScore * 0.55;
}

let lastMusicBrainzCall = 0;
let musicBrainzMinIntervalMs = 1100;
let rateLimitChain: Promise<void> = Promise.resolve();
const inFlightReleases = new Set<string>();
let artworkBackfillInFlight: Promise<ArtworkBackfillSummary> | null = null;

export function setMusicBrainzRateLimitMsForTest(ms: number): void {
	musicBrainzMinIntervalMs = Math.max(0, ms);
	lastMusicBrainzCall = 0;
}

function escapeLucenePhrase(raw: string): string {
	return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').trim();
}

function createAbortError(signal: AbortSignal): Error {
	if (signal.reason instanceof Error) return signal.reason;
	const err = new Error(
		typeof signal.reason === 'string' ? signal.reason : 'The operation was aborted.'
	);
	err.name = 'AbortError';
	return err;
}

export function waitMusicBrainzRateLimit(signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) {
		return Promise.reject(createAbortError(signal));
	}

	const prev = rateLimitChain;
	let releaseChain!: () => void;
	const nextChain = new Promise<void>((resolve) => {
		releaseChain = resolve;
	});
	rateLimitChain = nextChain;

	return new Promise<void>((resolve, reject) => {
		let settled = false;
		let isHead = false;
		let timer: ReturnType<typeof setTimeout> | null = null;

		const cleanup = () => {
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			if (signal) {
				signal.removeEventListener('abort', onAbort);
			}
		};

		const onAbort = () => {
			if (settled) return;
			settled = true;
			cleanup();
			if (isHead) {
				releaseChain();
			}
			reject(createAbortError(signal!));
		};

		if (signal) {
			signal.addEventListener('abort', onAbort, { once: true });
		}

		void prev.then(() => {
			isHead = true;
			if (settled || signal?.aborted) {
				if (!settled) {
					settled = true;
					cleanup();
					reject(createAbortError(signal!));
				}
				releaseChain();
				return;
			}

			if (musicBrainzMinIntervalMs <= 0) {
				settled = true;
				cleanup();
				lastMusicBrainzCall = Date.now();
				releaseChain();
				resolve();
				return;
			}

			const now = Date.now();
			const waitMs = Math.max(0, musicBrainzMinIntervalMs - (now - lastMusicBrainzCall));
			if (waitMs <= 0) {
				settled = true;
				cleanup();
				lastMusicBrainzCall = Date.now();
				releaseChain();
				resolve();
				return;
			}

			timer = setTimeout(() => {
				timer = null;
				if (settled || signal?.aborted) {
					if (!settled) {
						settled = true;
						cleanup();
						reject(createAbortError(signal!));
					}
					releaseChain();
					return;
				}
				settled = true;
				cleanup();
				lastMusicBrainzCall = Date.now();
				releaseChain();
				resolve();
			}, waitMs);
		});
	});
}

interface ProviderResult<T> {
	value: T | null;
	transientError: boolean;
}

interface MusicBrainzReleaseCandidate {
	mbid: string;
	releaseGroupMbid: string | null;
	releaseYear: number | null;
	score: number;
}

interface MusicBrainzReleaseApiItem {
	id?: string;
	title?: string;
	date?: string;
	score?: number;
	'artist-credit'?: Array<{
		name?: string;
		joinphrase?: string;
		artist?: { name?: string };
	}>;
	'release-group'?: {
		id?: string;
		title?: string;
		'first-release-date'?: string;
	};
}

function extractReleaseYear(dateStr?: string | null): number | null {
	const match = dateStr?.match(/^(\d{4})/);
	return match ? Number.parseInt(match[1], 10) : null;
}

function joinMusicBrainzArtistCredit(credits?: MusicBrainzReleaseApiItem['artist-credit']): string {
	if (!Array.isArray(credits) || credits.length === 0) return '';
	return credits
		.map((c) => `${c.name ?? c.artist?.name ?? ''}${c.joinphrase ?? ''}`)
		.join('')
		.trim();
}

async function queryMusicBrainzReleases(
	artist: string,
	album: string,
	targetArtist: string,
	targetAlbum: string
): Promise<ProviderResult<MusicBrainzReleaseCandidate[]>> {
	try {
		await waitMusicBrainzRateLimit();
		const query = `release:"${escapeLucenePhrase(album)}" AND artist:"${escapeLucenePhrase(artist)}"`;
		const url = `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(query)}&fmt=json&limit=5`;
		const res = await fetch(url, {
			headers: { 'User-Agent': ARTWORK_USER_AGENT },
			signal: AbortSignal.timeout(8000)
		});
		if (res.status === 429 || res.status >= 500) {
			return { value: null, transientError: true };
		}
		if (!res.ok) return { value: null, transientError: false };

		const data = (await res.json()) as { releases?: MusicBrainzReleaseApiItem[] };
		const items = Array.isArray(data.releases) ? data.releases : [];
		const candidates: MusicBrainzReleaseCandidate[] = [];

		for (const item of items) {
			if (!item.id) continue;
			const candidateArtist = joinMusicBrainzArtistCredit(item['artist-credit']);
			const candidateAlbum = item.title ?? item['release-group']?.title ?? '';

			// If artist-credit was present, verify match quality; if omitted by a minimal mock/API payload,
			// trust MusicBrainz's search score when present
			let matchScore = 1;
			if (candidateArtist && candidateAlbum) {
				matchScore = scoreAlbumCandidate({
					candidateArtist,
					candidateAlbum,
					targetArtist,
					targetAlbum
				});
				if (matchScore === 0) continue;
			} else if (typeof item.score === 'number' && item.score < 70) {
				continue;
			}

			candidates.push({
				mbid: item.id,
				releaseGroupMbid: item['release-group']?.id ?? null,
				releaseYear:
					extractReleaseYear(item.date) ??
					extractReleaseYear(item['release-group']?.['first-release-date']),
				score: matchScore
			});
		}

		candidates.sort((a, b) => b.score - a.score);
		return {
			value: candidates.length > 0 ? candidates : null,
			transientError: false
		};
	} catch {
		return { value: null, transientError: true };
	}
}

async function fetchMusicBrainzCandidates(
	artist: string,
	album: string
): Promise<ProviderResult<MusicBrainzReleaseCandidate[]>> {
	const cleanAlbum = cleanAlbumForArtworkSearch(album) || album;
	const first = await queryMusicBrainzReleases(artist, cleanAlbum, artist, album);
	if (first.value || first.transientError) {
		return first;
	}

	const primaryArtist = extractPrimaryArtist(artist);
	if (primaryArtist && primaryArtist.toLowerCase() !== artist.trim().toLowerCase()) {
		return queryMusicBrainzReleases(primaryArtist, cleanAlbum, artist, album);
	}

	return { value: null, transientError: false };
}

async function fetchMusicBrainzReleaseGroupByMbid(
	mbid: string
): Promise<ProviderResult<{ releaseGroupMbid: string | null; releaseYear: number | null }>> {
	try {
		await waitMusicBrainzRateLimit();
		const url = `https://musicbrainz.org/ws/2/release/${encodeURIComponent(mbid)}?inc=release-groups&fmt=json`;
		const res = await fetch(url, {
			headers: { 'User-Agent': ARTWORK_USER_AGENT },
			signal: AbortSignal.timeout(8000)
		});
		if (res.status === 429 || res.status >= 500) {
			return { value: null, transientError: true };
		}
		if (!res.ok) return { value: null, transientError: false };

		const data = (await res.json()) as {
			date?: string;
			'release-group'?: { id?: string; 'first-release-date'?: string };
		};
		const rgId = data['release-group']?.id ?? null;
		const releaseYear =
			extractReleaseYear(data.date) ??
			extractReleaseYear(data['release-group']?.['first-release-date']);
		return {
			value: { releaseGroupMbid: rgId, releaseYear },
			transientError: false
		};
	} catch {
		return { value: null, transientError: true };
	}
}

async function fetchCoverArtArchiveUrl(
	entity: 'release' | 'release-group',
	mbid: string
): Promise<ProviderResult<string>> {
	try {
		const res = await fetch(`https://coverartarchive.org/${entity}/${encodeURIComponent(mbid)}`, {
			headers: { 'User-Agent': ARTWORK_USER_AGENT },
			signal: AbortSignal.timeout(8000)
		});
		if (res.status === 429 || res.status >= 500) {
			return { value: null, transientError: true };
		}
		if (!res.ok) return { value: null, transientError: false };

		const data = (await res.json()) as {
			images?: Array<{
				front?: boolean;
				image?: string;
				thumbnails?: { 500?: string; 250?: string; large?: string; small?: string };
			}>;
		};
		const front = data.images?.find((img) => img.front) ?? data.images?.[0];
		const chosen =
			front?.thumbnails?.['500'] ??
			front?.thumbnails?.large ??
			front?.thumbnails?.['250'] ??
			front?.thumbnails?.small ??
			front?.image ??
			null;
		return { value: normalizeArtworkUrl(chosen), transientError: false };
	} catch {
		return { value: null, transientError: true };
	}
}

interface DeezerApiError {
	type?: string;
	message?: string;
	code?: number;
}

function isDeezerTransientError(err: DeezerApiError): boolean {
	// Deezer returns HTTP 200 with code 4 for "Quota limit exceeded" and 500/503/700 for transient faults
	return err.code === 4 || err.code === 500 || err.code === 503 || err.code === 700;
}

interface DeezerAlbumItem {
	title?: string;
	cover_big?: string;
	cover_xl?: string;
	cover_medium?: string;
	artist?: { name?: string };
}

interface DeezerTrackItem {
	title?: string;
	artist?: { name?: string };
	album?: {
		title?: string;
		cover_big?: string;
		cover_xl?: string;
		cover_medium?: string;
	};
}

function pickDeezerCover(
	item?: { cover_big?: string; cover_xl?: string; cover_medium?: string } | null
): string | null {
	if (!item) return null;
	return (
		normalizeArtworkUrl(item.cover_big) ??
		normalizeArtworkUrl(item.cover_xl) ??
		normalizeArtworkUrl(item.cover_medium)
	);
}

async function queryDeezerAlbums(
	query: string,
	limit: number,
	targetArtist: string,
	targetAlbum: string
): Promise<ProviderResult<string>> {
	try {
		const res = await fetch(
			`https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=${limit}`,
			{
				headers: { 'User-Agent': ARTWORK_USER_AGENT },
				signal: AbortSignal.timeout(8000)
			}
		);
		if (res.status === 429 || res.status >= 500) {
			return { value: null, transientError: true };
		}
		if (!res.ok) return { value: null, transientError: false };

		const data = (await res.json()) as {
			error?: DeezerApiError;
			data?: DeezerAlbumItem[];
		};
		if (data.error) {
			return { value: null, transientError: isDeezerTransientError(data.error) };
		}

		const items = Array.isArray(data.data) ? data.data : [];
		let bestUrl: string | null = null;
		let bestScore = 0;

		for (const item of items) {
			const coverUrl = pickDeezerCover(item);
			if (!coverUrl) continue;

			const score = scoreAlbumCandidate({
				candidateArtist: item.artist?.name,
				candidateAlbum: item.title,
				targetArtist,
				targetAlbum
			});
			if (score > bestScore) {
				bestScore = score;
				bestUrl = coverUrl;
			}
		}

		return { value: bestUrl, transientError: false };
	} catch {
		return { value: null, transientError: true };
	}
}

async function queryDeezerTracks(
	query: string,
	targetArtist: string,
	targetAlbum?: string | null,
	targetTrack?: string | null
): Promise<ProviderResult<string>> {
	try {
		const res = await fetch(
			`https://api.deezer.com/search/track?q=${encodeURIComponent(query)}&limit=8`,
			{
				headers: { 'User-Agent': ARTWORK_USER_AGENT },
				signal: AbortSignal.timeout(8000)
			}
		);
		if (res.status === 429 || res.status >= 500) {
			return { value: null, transientError: true };
		}
		if (!res.ok) return { value: null, transientError: false };

		const data = (await res.json()) as {
			error?: DeezerApiError;
			data?: DeezerTrackItem[];
		};
		if (data.error) {
			return { value: null, transientError: isDeezerTransientError(data.error) };
		}

		const items = Array.isArray(data.data) ? data.data : [];
		let bestUrl: string | null = null;
		let bestScore = 0;

		for (const item of items) {
			const coverUrl = pickDeezerCover(item.album);
			if (!coverUrl) continue;

			const score = scoreTrackCandidate({
				candidateArtist: item.artist?.name,
				candidateTrack: item.title,
				candidateAlbum: item.album?.title,
				targetArtist,
				targetAlbum,
				targetTrack
			});
			if (score > bestScore) {
				bestScore = score;
				bestUrl = coverUrl;
			}
		}

		return { value: bestUrl, transientError: false };
	} catch {
		return { value: null, transientError: true };
	}
}

async function fetchDeezerAlbumCover(
	artist: string,
	album: string,
	trackName?: string | null
): Promise<ProviderResult<{ url: string; source: 'deezer-album' | 'deezer-track' }>> {
	const cleanAlbum = cleanAlbumForArtworkSearch(album) || album;
	const cleanArtist = artist.replace(/"/g, '').trim();
	const primaryArtist = extractPrimaryArtist(artist).replace(/"/g, '').trim();

	// 1. Strict fielded album search
	const fieldedQuery = `artist:"${cleanArtist}" album:"${cleanAlbum.replace(/"/g, '')}"`;
	const strictRes = await queryDeezerAlbums(fieldedQuery, 5, artist, album);
	if (strictRes.value) {
		return { value: { url: strictRes.value, source: 'deezer-album' }, transientError: false };
	}
	if (strictRes.transientError) {
		return { value: null, transientError: true };
	}

	// 2. Relaxed unfielded album search (catches punctuation, diacritics, collaborations)
	const relaxedQuery = `${primaryArtist || cleanArtist} ${cleanAlbum}`.trim();
	const relaxedRes = await queryDeezerAlbums(relaxedQuery, 8, artist, album);
	if (relaxedRes.value) {
		return { value: { url: relaxedRes.value, source: 'deezer-album' }, transientError: false };
	}
	if (relaxedRes.transientError) {
		return { value: null, transientError: true };
	}

	// 3. Track / single fallback (rescues singles whose art only appears on /search/track)
	const trackSearchTerm = trackName?.trim()
		? cleanAlbumForArtworkSearch(trackName) || trackName.trim()
		: cleanAlbum;
	const trackQuery = `${primaryArtist || cleanArtist} ${trackSearchTerm}`.trim();
	const trackRes = await queryDeezerTracks(trackQuery, artist, album, trackName);
	if (trackRes.value) {
		return { value: { url: trackRes.value, source: 'deezer-track' }, transientError: false };
	}

	return { value: null, transientError: trackRes.transientError };
}

interface ItunesSearchResult {
	artistName?: string;
	collectionName?: string;
	trackName?: string;
	artworkUrl100?: string;
	artworkUrl60?: string;
}

function upgradeItunesArtworkUrl(item: ItunesSearchResult): string | null {
	const raw = item.artworkUrl100 ?? item.artworkUrl60 ?? null;
	if (!raw) return null;
	const upgraded = raw.replace(/\/\d+x\d+bb\.(?:jpg|jpeg|png|webp)$/i, '/600x600bb.jpg');
	return normalizeArtworkUrl(upgraded);
}

async function queryItunes(
	term: string,
	entity: 'album' | 'song'
): Promise<ProviderResult<ItunesSearchResult[]>> {
	try {
		const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=${entity}&limit=8`;
		const res = await fetch(url, {
			headers: { 'User-Agent': ARTWORK_USER_AGENT },
			signal: AbortSignal.timeout(8000)
		});
		if (res.status === 403 || res.status === 429 || res.status >= 500) {
			return { value: null, transientError: true };
		}
		if (!res.ok) return { value: null, transientError: false };

		const data = (await res.json()) as { results?: ItunesSearchResult[] };
		const results = Array.isArray(data.results) ? data.results : [];
		return { value: results, transientError: false };
	} catch {
		return { value: null, transientError: true };
	}
}

async function fetchItunesAlbumCover(
	artist: string,
	album: string,
	trackName?: string | null
): Promise<ProviderResult<{ url: string; source: 'itunes-album' | 'itunes-song' }>> {
	const cleanAlbum = cleanAlbumForArtworkSearch(album) || album;
	const primaryArtist = extractPrimaryArtist(artist);

	const albumRes = await queryItunes(`${primaryArtist || artist} ${cleanAlbum}`.trim(), 'album');
	if (albumRes.transientError) {
		return { value: null, transientError: true };
	}
	if (albumRes.value) {
		let bestUrl: string | null = null;
		let bestScore = 0;
		for (const item of albumRes.value) {
			const coverUrl = upgradeItunesArtworkUrl(item);
			if (!coverUrl) continue;
			const score = scoreAlbumCandidate({
				candidateArtist: item.artistName,
				candidateAlbum: item.collectionName,
				targetArtist: artist,
				targetAlbum: album
			});
			if (score > bestScore) {
				bestScore = score;
				bestUrl = coverUrl;
			}
		}
		if (bestUrl) {
			return { value: { url: bestUrl, source: 'itunes-album' }, transientError: false };
		}
	}

	const songTerm = `${primaryArtist || artist} ${
		trackName?.trim() ? cleanAlbumForArtworkSearch(trackName) || trackName.trim() : cleanAlbum
	}`.trim();
	const songRes = await queryItunes(songTerm, 'song');
	if (songRes.transientError) {
		return { value: null, transientError: true };
	}
	if (songRes.value) {
		let bestUrl: string | null = null;
		let bestScore = 0;
		for (const item of songRes.value) {
			const coverUrl = upgradeItunesArtworkUrl(item);
			if (!coverUrl) continue;
			const score = scoreTrackCandidate({
				candidateArtist: item.artistName,
				candidateTrack: item.trackName,
				candidateAlbum: item.collectionName,
				targetArtist: artist,
				targetAlbum: album,
				targetTrack: trackName
			});
			if (score > bestScore) {
				bestScore = score;
				bestUrl = coverUrl;
			}
		}
		if (bestUrl) {
			return { value: { url: bestUrl, source: 'itunes-song' }, transientError: false };
		}
	}

	return { value: null, transientError: false };
}

export function parseReleaseMetadata(rawJson: string | null | undefined): ReleaseArtworkMeta {
	if (!rawJson) return {};
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as ReleaseArtworkMeta;
		}
	} catch {
		// Fall through to empty metadata object
	}
	return {};
}

export function isReleaseArtworkEligible(
	release: {
		coverUrl: string | null;
		artworkCheckedAt: Date | null;
		metadataJson?: string | null;
	},
	nowMs = Date.now()
): boolean {
	if (release.coverUrl) return false;
	if (!release.artworkCheckedAt) return true;

	const meta = parseReleaseMetadata(release.metadataJson);
	if ((meta.artworkResolverVersion ?? 1) < ARTWORK_RESOLVER_VERSION) {
		return true;
	}
	if (typeof meta.artworkNextRetryAt === 'number' && Number.isFinite(meta.artworkNextRetryAt)) {
		return nowMs >= meta.artworkNextRetryAt;
	}
	return nowMs - release.artworkCheckedAt.getTime() >= LEGACY_ARTWORK_RETRY_TTL_MS;
}

function computeNextRetryAt(attempts: number, hadTransientError: boolean, nowMs: number): number {
	const table = hadTransientError ? TRANSIENT_RETRY_BACKOFFS_MS : NOT_FOUND_RETRY_BACKOFFS_MS;
	const idx = Math.max(0, Math.min(table.length - 1, attempts - 1));
	return nowMs + table[idx];
}

interface ArtworkLookupOutcome {
	coverUrl: string | null;
	source: ArtworkSource | null;
	mbid: string | null;
	releaseGroupMbid: string | null;
	releaseYear: number | null;
	hadTransientError: boolean;
}

async function resolveArtworkAcrossProviders(params: {
	artistName: string;
	albumName: string;
	trackName?: string | null;
	mbid?: string | null;
	releaseGroupMbid?: string | null;
	releaseYear?: number | null;
}): Promise<ArtworkLookupOutcome> {
	let mbid = params.mbid?.trim() || null;
	let releaseGroupMbid = params.releaseGroupMbid?.trim() || null;
	let releaseYear = params.releaseYear ?? null;
	let coverUrl: string | null = null;
	let source: ArtworkSource | null = null;
	let hadTransientError = false;

	const triedReleaseMbids = new Set<string>();
	const triedReleaseGroupMbids = new Set<string>();

	const tryCaaRelease = async (id: string) => {
		if (!id || triedReleaseMbids.has(id) || coverUrl) return;
		triedReleaseMbids.add(id);
		const res = await fetchCoverArtArchiveUrl('release', id);
		if (res.transientError) hadTransientError = true;
		if (res.value) {
			coverUrl = res.value;
			source = 'caa-release';
		}
	};

	const tryCaaReleaseGroup = async (rgId: string) => {
		if (!rgId || triedReleaseGroupMbids.has(rgId) || coverUrl) return;
		triedReleaseGroupMbids.add(rgId);
		const res = await fetchCoverArtArchiveUrl('release-group', rgId);
		if (res.transientError) hadTransientError = true;
		if (res.value) {
			coverUrl = res.value;
			source = 'caa-release-group';
		}
	};

	// 1. Existing MBID path: check CAA release, CAA release-group, and MB release->release-group lookup
	let mbidLookupMissing = false;
	if (mbid) {
		await tryCaaRelease(mbid);
		if (!coverUrl && releaseGroupMbid) {
			await tryCaaReleaseGroup(releaseGroupMbid);
		}
		if (!coverUrl && !releaseGroupMbid) {
			// Some scrobblers submit a release-group MBID in release_mbid
			await tryCaaReleaseGroup(mbid);
		}
		if (!coverUrl && !releaseGroupMbid) {
			const rgLookup = await fetchMusicBrainzReleaseGroupByMbid(mbid);
			if (rgLookup.transientError) {
				hadTransientError = true;
			} else if (rgLookup.value) {
				releaseYear = releaseYear ?? rgLookup.value.releaseYear;
				if (rgLookup.value.releaseGroupMbid) {
					releaseGroupMbid = rgLookup.value.releaseGroupMbid;
					await tryCaaReleaseGroup(releaseGroupMbid);
				}
			} else {
				// Stored MBID did not exist in MusicBrainz; allow text-search fallback below
				mbidLookupMissing = true;
			}
		}
	}

	// 2. MusicBrainz text search + CAA release & release-group candidates
	if (!coverUrl && (!mbid || mbidLookupMissing)) {
		const mb = await fetchMusicBrainzCandidates(params.artistName, params.albumName);
		if (mb.transientError) hadTransientError = true;
		const candidates = mb.value ?? [];
		if (candidates.length > 0) {
			mbid = mbid ?? candidates[0].mbid;
			releaseGroupMbid = releaseGroupMbid ?? candidates[0].releaseGroupMbid;
			releaseYear = releaseYear ?? candidates[0].releaseYear;

			for (const candidate of candidates.slice(0, 3)) {
				await tryCaaRelease(candidate.mbid);
				if (coverUrl) break;
				if (candidate.releaseGroupMbid) {
					await tryCaaReleaseGroup(candidate.releaseGroupMbid);
					if (coverUrl) {
						releaseGroupMbid = candidate.releaseGroupMbid;
						break;
					}
				}
			}
		}
	}

	// 3. Hardened Deezer fallback (fielded -> relaxed -> track)
	if (!coverUrl) {
		const deezer = await fetchDeezerAlbumCover(
			params.artistName,
			params.albumName,
			params.trackName
		);
		if (deezer.transientError) hadTransientError = true;
		if (deezer.value) {
			coverUrl = deezer.value.url;
			source = deezer.value.source;
		}
	}

	// 4. Keyless iTunes / Apple Music fallback (album -> song)
	if (!coverUrl) {
		const itunes = await fetchItunesAlbumCover(
			params.artistName,
			params.albumName,
			params.trackName
		);
		if (itunes.transientError) hadTransientError = true;
		if (itunes.value) {
			coverUrl = itunes.value.url;
			source = itunes.value.source;
		}
	}

	return {
		coverUrl,
		source,
		mbid,
		releaseGroupMbid,
		releaseYear,
		hadTransientError
	};
}

export async function lookupAlbumArtwork(
	artistName: string,
	albumName: string,
	options?: { trackName?: string | null }
): Promise<string | null> {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') return null;

	const outcome = await resolveArtworkAcrossProviders({
		artistName,
		albumName,
		trackName: options?.trackName ?? null
	});
	return outcome.coverUrl;
}

export async function lookupTrackArtwork(
	artistName: string,
	trackName: string
): Promise<string | null> {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') return null;
	const cleanArtist = extractPrimaryArtist(artistName) || artistName.trim();
	const cleanTrack = cleanAlbumForArtworkSearch(trackName) || trackName.trim();
	if (!cleanArtist || !cleanTrack) return null;

	const deezer = await queryDeezerTracks(
		`${cleanArtist} ${cleanTrack}`.trim(),
		artistName,
		null,
		trackName
	);
	if (deezer.value) return deezer.value;

	const itunes = await queryItunes(`${cleanArtist} ${cleanTrack}`.trim(), 'song');
	if (itunes.value) {
		let bestUrl: string | null = null;
		let bestScore = 0;
		for (const item of itunes.value) {
			const coverUrl = upgradeItunesArtworkUrl(item);
			if (!coverUrl) continue;
			const score = scoreTrackCandidate({
				candidateArtist: item.artistName,
				candidateTrack: item.trackName,
				candidateAlbum: item.collectionName,
				targetArtist: artistName,
				targetTrack: trackName
			});
			if (score > bestScore) {
				bestScore = score;
				bestUrl = coverUrl;
			}
		}
		if (bestUrl) return bestUrl;
	}

	return null;
}

export async function resolveReleaseArtwork(
	releaseId: string,
	options?: { force?: boolean; trackName?: string | null }
): Promise<void> {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') return;
	if (inFlightReleases.has(releaseId)) return;
	if (inFlightReleases.size >= MAX_PENDING_ARTWORK_LOOKUPS) return;

	inFlightReleases.add(releaseId);
	try {
		const [release] = await db.select().from(releases).where(eq(releases.id, releaseId)).limit(1);

		if (!release || release.coverUrl) {
			return;
		}
		const nowMs = Date.now();
		if (!options?.force && !isReleaseArtworkEligible(release, nowMs)) {
			return;
		}

		const existingMeta = parseReleaseMetadata(release.metadataJson);
		let sampleTrackName = options?.trackName?.trim() || null;
		if (!sampleTrackName) {
			const [sampleScrobble] = await db
				.select({ trackName: scrobbles.trackName })
				.from(scrobbles)
				.where(eq(scrobbles.releaseId, releaseId))
				.orderBy(desc(scrobbles.listenedAt))
				.limit(1);
			sampleTrackName = sampleScrobble?.trackName ?? null;
		}

		const outcome = await resolveArtworkAcrossProviders({
			artistName: release.artistName,
			albumName: release.albumName,
			trackName: sampleTrackName,
			mbid: release.mbid,
			releaseGroupMbid:
				typeof existingMeta.releaseGroupMbid === 'string' ? existingMeta.releaseGroupMbid : null,
			releaseYear: release.releaseYear
		});

		const finishMs = Date.now();
		const prevAttempts =
			(existingMeta.artworkResolverVersion ?? 1) < ARTWORK_RESOLVER_VERSION
				? 0
				: typeof existingMeta.artworkAttempts === 'number'
					? existingMeta.artworkAttempts
					: 0;
		const attempts = prevAttempts + 1;

		const updatedMeta: ReleaseArtworkMeta = {
			...existingMeta,
			artworkResolverVersion: ARTWORK_RESOLVER_VERSION,
			artworkAttempts: attempts,
			...(outcome.releaseGroupMbid ? { releaseGroupMbid: outcome.releaseGroupMbid } : {}),
			...(outcome.coverUrl
				? {
						artworkSource: outcome.source ?? undefined,
						artworkLastError: null,
						artworkNextRetryAt: null
					}
				: {
						artworkLastError: outcome.hadTransientError ? 'transient' : 'not_found',
						artworkNextRetryAt: computeNextRetryAt(attempts, outcome.hadTransientError, finishMs)
					})
		};

		await db
			.update(releases)
			.set({
				mbid: outcome.mbid,
				releaseYear: outcome.releaseYear,
				coverUrl: outcome.coverUrl,
				artworkCheckedAt: new Date(finishMs),
				metadataJson: JSON.stringify(updatedMeta)
			})
			.where(eq(releases.id, releaseId));

		if (outcome.coverUrl) {
			await Promise.all([
				db
					.update(nowPlaying)
					.set({ coverUrl: outcome.coverUrl })
					.where(
						and(
							isNull(nowPlaying.coverUrl),
							or(
								eq(nowPlaying.releaseId, releaseId),
								and(
									sql`lower(${nowPlaying.artistName}) = lower(${release.artistName})`,
									sql`lower(${nowPlaying.albumName}) = lower(${release.albumName})`
								)
							)
						)
					),
				db
					.update(rotationItems)
					.set({ coverUrl: outcome.coverUrl })
					.where(
						and(
							isNull(rotationItems.coverUrl),
							sql`lower(${rotationItems.artistName}) = lower(${release.artistName})`,
							sql`lower(${rotationItems.albumName}) = lower(${release.albumName})`
						)
					)
			]);
		}
	} finally {
		inFlightReleases.delete(releaseId);
	}
}

export function queueMissingArtworkLookups(releaseIds: string[], maxCount = 5): number {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') return 0;
	if (releaseIds.length === 0 || maxCount <= 0) return 0;

	let queued = 0;
	const seen = new Set<string>();
	for (const rawId of releaseIds) {
		if (queued >= maxCount) break;
		if (inFlightReleases.size + queued >= MAX_PENDING_ARTWORK_LOOKUPS) break;
		const id = rawId?.trim();
		if (!id || seen.has(id) || inFlightReleases.has(id)) continue;
		seen.add(id);
		queued += 1;
		void resolveReleaseArtwork(id).catch(() => {});
	}
	return queued;
}

export interface ArtworkBackfillSummary {
	candidates: number;
	processed: number;
	resolved: number;
}

export async function runArtworkBackfillPass(options?: {
	limit?: number;
	now?: Date;
	actorId?: string;
}): Promise<ArtworkBackfillSummary> {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') {
		return { candidates: 0, processed: 0, resolved: 0 };
	}
	if (!options?.actorId && artworkBackfillInFlight) return artworkBackfillInFlight;

	const runPromise = executeArtworkBackfillPass(options).finally(() => {
		if (artworkBackfillInFlight === runPromise) {
			artworkBackfillInFlight = null;
		}
	});
	if (!options?.actorId) {
		artworkBackfillInFlight = runPromise;
	}
	return runPromise;
}

async function executeArtworkBackfillPass(options?: {
	limit?: number;
	now?: Date;
	actorId?: string;
}): Promise<ArtworkBackfillSummary> {
	const limit = Math.max(1, Math.min(50, Math.floor(options?.limit ?? 12)));
	const nowMs = (options?.now ?? new Date()).getTime();
	const scanLimit = Math.min(250, limit * 8);

	const missingFilter = or(isNull(releases.coverUrl), eq(releases.coverUrl, ''));

	// Prioritize missing releases by play count, then by most recent listen
	const missingRows = options?.actorId
		? await db
				.select({
					id: releases.id,
					coverUrl: releases.coverUrl,
					artworkCheckedAt: releases.artworkCheckedAt,
					metadataJson: releases.metadataJson,
					playCount: sql<number>`count(${scrobbles.id})`.as('play_count'),
					latestListen: sql<number>`coalesce(max(${scrobbles.listenedAt}), 0)`.as('latest_listen')
				})
				.from(releases)
				.innerJoin(scrobbles, eq(scrobbles.releaseId, releases.id))
				.where(and(eq(scrobbles.actorId, options.actorId), missingFilter))
				.groupBy(releases.id)
				.orderBy(
					desc(sql`count(${scrobbles.id})`),
					desc(sql`coalesce(max(${scrobbles.listenedAt}), 0)`)
				)
				.limit(scanLimit)
		: await db
				.select({
					id: releases.id,
					coverUrl: releases.coverUrl,
					artworkCheckedAt: releases.artworkCheckedAt,
					metadataJson: releases.metadataJson,
					playCount: sql<number>`count(${scrobbles.id})`.as('play_count'),
					latestListen: sql<number>`coalesce(max(${scrobbles.listenedAt}), 0)`.as('latest_listen')
				})
				.from(releases)
				.leftJoin(scrobbles, eq(scrobbles.releaseId, releases.id))
				.where(missingFilter)
				.groupBy(releases.id)
				.orderBy(
					desc(sql`count(${scrobbles.id})`),
					desc(sql`coalesce(max(${scrobbles.listenedAt}), 0)`)
				)
				.limit(scanLimit);

	const eligibleIds = missingRows
		.filter((row) => !inFlightReleases.has(row.id) && isReleaseArtworkEligible(row, nowMs))
		.slice(0, limit)
		.map((row) => row.id);

	const summary: ArtworkBackfillSummary = {
		candidates: eligibleIds.length,
		processed: 0,
		resolved: 0
	};

	for (const releaseId of eligibleIds) {
		try {
			await resolveReleaseArtwork(releaseId);
			summary.processed += 1;
			const [after] = await db
				.select({ coverUrl: releases.coverUrl })
				.from(releases)
				.where(eq(releases.id, releaseId))
				.limit(1);
			if (after?.coverUrl) {
				summary.resolved += 1;
			}
		} catch (err) {
			console.error(`[artwork] Backfill failed for release ${releaseId}:`, err);
		}
	}

	return summary;
}
