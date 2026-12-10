import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { db } from './db';
import { nowPlaying, releases } from './db/schema';

const BRACKET_GROUP_RE = /\s*[([][^()[\]]+[)\]]/g;
const EDITION_KEYWORD_RE =
	/\b(?:remaster(?:ed)?|deluxe|expanded|anniversary|bonus|explicit|clean|edition|version|mono|stereo|live)\b/i;
const DASH_EDITION_RE =
	/\s*-\s*(?:\d{4}\s+)?(?:remaster(?:ed)?|deluxe|expanded|anniversary|bonus\s+track|explicit|single|ep)\b.*$/i;

export function stripEditionSuffixes(raw: string): string {
	const bounded = raw.trim().slice(0, 500);
	const withoutBrackets = bounded.replace(BRACKET_GROUP_RE, (match) =>
		EDITION_KEYWORD_RE.test(match) ? '' : match
	);
	return withoutBrackets.replace(DASH_EDITION_RE, '').replace(/\s+/g, ' ').trim();
}

export function normalizeKeyPart(raw: string): string {
	const stripped = stripEditionSuffixes(raw);
	const unicodeClean = stripped
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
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

let lastMusicBrainzCall = 0;
let rateLimitChain: Promise<void> = Promise.resolve();
const inFlightReleases = new Set<string>();
const MAX_PENDING_ARTWORK_LOOKUPS = 150;
const ARTWORK_RETRY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function escapeLucenePhrase(raw: string): string {
	return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').trim();
}

function upgradeToHttps(rawUrl: string | null): string | null {
	if (!rawUrl) return null;
	if (/^http:\/\/(?:[\w-]+\.)?(?:coverartarchive\.org|archive\.org)\//i.test(rawUrl)) {
		return `https://${rawUrl.slice('http://'.length)}`;
	}
	return rawUrl;
}

function waitMusicBrainzRateLimit(): Promise<void> {
	const next = rateLimitChain.then(async () => {
		const now = Date.now();
		const waitMs = Math.max(0, 1100 - (now - lastMusicBrainzCall));
		if (waitMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, waitMs));
		}
		lastMusicBrainzCall = Date.now();
	});
	rateLimitChain = next.catch(() => {});
	return next;
}

interface ProviderResult<T> {
	value: T | null;
	transientError: boolean;
}

async function fetchMusicBrainzRelease(
	artist: string,
	album: string
): Promise<ProviderResult<{ mbid: string; releaseYear: number | null }>> {
	try {
		await waitMusicBrainzRateLimit();
		const cleanAlbum = stripEditionSuffixes(album) || album;
		const query = `release:"${escapeLucenePhrase(cleanAlbum)}" AND artist:"${escapeLucenePhrase(artist)}"`;
		const url = `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(query)}&fmt=json&limit=3`;
		const res = await fetch(url, {
			headers: {
				'User-Agent': 'FediScrobble/0.4.0 (https://fediscrobble.app)'
			},
			signal: AbortSignal.timeout(8000)
		});
		if (res.status === 429 || res.status >= 500) {
			return { value: null, transientError: true };
		}
		if (!res.ok) return { value: null, transientError: false };

		const data = (await res.json()) as {
			releases?: Array<{ id: string; date?: string }>;
		};
		const match = data.releases?.[0];
		if (!match?.id) return { value: null, transientError: false };

		const yearMatch = match.date?.match(/^(\d{4})/);
		return {
			value: {
				mbid: match.id,
				releaseYear: yearMatch ? Number.parseInt(yearMatch[1], 10) : null
			},
			transientError: false
		};
	} catch {
		return { value: null, transientError: true };
	}
}

async function fetchCoverArtArchiveUrl(mbid: string): Promise<ProviderResult<string>> {
	try {
		const res = await fetch(`https://coverartarchive.org/release/${encodeURIComponent(mbid)}`, {
			headers: {
				'User-Agent': 'FediScrobble/0.4.0 (https://fediscrobble.app)'
			},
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
				thumbnails?: { 500?: string; large?: string; small?: string };
			}>;
		};
		const front = data.images?.find((img) => img.front) ?? data.images?.[0];
		const chosen = front?.thumbnails?.['500'] ?? front?.thumbnails?.large ?? front?.image ?? null;
		return { value: upgradeToHttps(chosen), transientError: false };
	} catch {
		return { value: null, transientError: true };
	}
}

async function fetchDeezerAlbumCover(
	artist: string,
	album: string
): Promise<ProviderResult<string>> {
	try {
		const cleanAlbum = stripEditionSuffixes(album) || album;
		const query = `artist:"${artist.replace(/"/g, '')}" album:"${cleanAlbum.replace(/"/g, '')}"`;
		const res = await fetch(
			`https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=1`,
			{
				headers: {
					'User-Agent': 'FediScrobble/0.4.0 (https://fediscrobble.app)'
				},
				signal: AbortSignal.timeout(8000)
			}
		);
		if (res.status === 429 || res.status >= 500) {
			return { value: null, transientError: true };
		}
		if (!res.ok) return { value: null, transientError: false };

		const data = (await res.json()) as {
			data?: Array<{ cover_big?: string; cover_medium?: string; cover_xl?: string }>;
		};
		const match = data.data?.[0];
		const chosen = match?.cover_big ?? match?.cover_xl ?? match?.cover_medium ?? null;
		return { value: chosen, transientError: false };
	} catch {
		return { value: null, transientError: true };
	}
}

export async function lookupAlbumArtwork(
	artistName: string,
	albumName: string
): Promise<string | null> {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') return null;

	const mb = await fetchMusicBrainzRelease(artistName, albumName);
	if (mb.value?.mbid) {
		const caa = await fetchCoverArtArchiveUrl(mb.value.mbid);
		if (caa.value) return caa.value;
	}
	const deezer = await fetchDeezerAlbumCover(artistName, albumName);
	return deezer.value;
}

export async function resolveReleaseArtwork(
	releaseId: string,
	options?: { force?: boolean }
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
		if (
			!options?.force &&
			release.artworkCheckedAt &&
			Date.now() - release.artworkCheckedAt.getTime() < ARTWORK_RETRY_TTL_MS
		) {
			return;
		}

		let mbid = release.mbid;
		let releaseYear = release.releaseYear;
		let coverUrl: string | null = null;
		let hadTransientError = false;

		if (!mbid) {
			const mb = await fetchMusicBrainzRelease(release.artistName, release.albumName);
			if (mb.transientError) hadTransientError = true;
			if (mb.value) {
				mbid = mb.value.mbid;
				releaseYear = releaseYear ?? mb.value.releaseYear;
			}
		}

		if (mbid) {
			const caa = await fetchCoverArtArchiveUrl(mbid);
			if (caa.transientError) hadTransientError = true;
			coverUrl = caa.value;
		}

		if (!coverUrl) {
			const deezer = await fetchDeezerAlbumCover(release.artistName, release.albumName);
			if (deezer.transientError) hadTransientError = true;
			coverUrl = deezer.value;
		}

		// Only negative-cache artworkCheckedAt when we found artwork OR providers cleanly reported not-found
		await db
			.update(releases)
			.set({
				mbid,
				releaseYear,
				coverUrl,
				...(coverUrl || !hadTransientError ? { artworkCheckedAt: new Date() } : {})
			})
			.where(eq(releases.id, releaseId));

		if (coverUrl) {
			await db
				.update(nowPlaying)
				.set({ coverUrl })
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
				);
		}
	} finally {
		inFlightReleases.delete(releaseId);
	}
}
