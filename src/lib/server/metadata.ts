import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from './db';
import { nowPlaying, releases } from './db/schema';

const EDITION_PATTERNS = [
	/\s*[([](?:[^()[\]]*?\b(?:remaster(?:ed)?|deluxe|expanded|anniversary|bonus|explicit|clean|edition|version|mono|stereo|live)\b[^()[\]]*?)[)\]]/gi,
	/\s*-\s*(?:\d{4}\s+)?(?:remaster(?:ed)?|deluxe|expanded|anniversary|bonus\s+track|explicit|single|ep)\b.*$/i
];

export function stripEditionSuffixes(raw: string): string {
	let result = raw.trim();
	for (const pattern of EDITION_PATTERNS) {
		result = result.replace(pattern, '');
	}
	return result.replace(/\s+/g, ' ').trim();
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

async function fetchMusicBrainzRelease(
	artist: string,
	album: string
): Promise<{ mbid: string; releaseYear: number | null } | null> {
	await waitMusicBrainzRateLimit();
	const query = `release:"${album.replace(/"/g, '')}" AND artist:"${artist.replace(/"/g, '')}"`;
	const url = `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(query)}&fmt=json&limit=3`;
	const res = await fetch(url, {
		headers: {
			'User-Agent': 'FediScrobble/0.4.0 (https://fediscrobble.app)'
		},
		signal: AbortSignal.timeout(8000)
	});
	if (!res.ok) return null;

	const data = (await res.json()) as {
		releases?: Array<{ id: string; date?: string }>;
	};
	const match = data.releases?.[0];
	if (!match?.id) return null;

	const yearMatch = match.date?.match(/^(\d{4})/);
	return {
		mbid: match.id,
		releaseYear: yearMatch ? Number.parseInt(yearMatch[1], 10) : null
	};
}

async function fetchCoverArtArchiveUrl(mbid: string): Promise<string | null> {
	const res = await fetch(`https://coverartarchive.org/release/${encodeURIComponent(mbid)}`, {
		headers: {
			'User-Agent': 'FediScrobble/0.4.0 (https://fediscrobble.app)'
		},
		signal: AbortSignal.timeout(8000)
	});
	if (!res.ok) return null;

	const data = (await res.json()) as {
		images?: Array<{
			front?: boolean;
			image?: string;
			thumbnails?: { 500?: string; large?: string; small?: string };
		}>;
	};
	const front = data.images?.find((img) => img.front) ?? data.images?.[0];
	return front?.thumbnails?.['500'] ?? front?.thumbnails?.large ?? front?.image ?? null;
}

async function fetchDeezerAlbumCover(artist: string, album: string): Promise<string | null> {
	const query = `artist:"${artist.replace(/"/g, '')}" album:"${album.replace(/"/g, '')}"`;
	const res = await fetch(
		`https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=1`,
		{
			signal: AbortSignal.timeout(8000)
		}
	);
	if (!res.ok) return null;

	const data = (await res.json()) as {
		data?: Array<{ cover_big?: string; cover_medium?: string; cover_xl?: string }>;
	};
	const match = data.data?.[0];
	return match?.cover_big ?? match?.cover_xl ?? match?.cover_medium ?? null;
}

export async function lookupAlbumArtwork(
	artistName: string,
	albumName: string
): Promise<string | null> {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') return null;
	try {
		const mb = await fetchMusicBrainzRelease(artistName, albumName);
		if (mb?.mbid) {
			const caa = await fetchCoverArtArchiveUrl(mb.mbid);
			if (caa) return caa;
		}
		return await fetchDeezerAlbumCover(artistName, albumName);
	} catch {
		return null;
	}
}

export async function resolveReleaseArtwork(releaseId: string): Promise<void> {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') return;
	if (inFlightReleases.has(releaseId)) return;
	if (inFlightReleases.size >= MAX_PENDING_ARTWORK_LOOKUPS) return;

	inFlightReleases.add(releaseId);
	try {
		const [release] = await db.select().from(releases).where(eq(releases.id, releaseId)).limit(1);

		if (!release || release.coverUrl || release.artworkCheckedAt) {
			return;
		}

		let mbid = release.mbid;
		let releaseYear = release.releaseYear;
		let coverUrl: string | null = null;

		try {
			if (!mbid) {
				const mb = await fetchMusicBrainzRelease(release.artistName, release.albumName);
				if (mb) {
					mbid = mb.mbid;
					releaseYear = releaseYear ?? mb.releaseYear;
				}
			}
			if (mbid) {
				coverUrl = await fetchCoverArtArchiveUrl(mbid);
			}
			if (!coverUrl) {
				coverUrl = await fetchDeezerAlbumCover(release.artistName, release.albumName);
			}
		} catch {
			// Best-effort background enrichment; never fail scrobble ingestion
		}

		await db
			.update(releases)
			.set({
				mbid,
				releaseYear,
				coverUrl,
				artworkCheckedAt: new Date()
			})
			.where(eq(releases.id, releaseId));

		if (coverUrl) {
			await db
				.update(nowPlaying)
				.set({ coverUrl })
				.where(
					and(
						sql`lower(${nowPlaying.artistName}) = lower(${release.artistName})`,
						sql`lower(${nowPlaying.albumName}) = lower(${release.albumName})`,
						isNull(nowPlaying.coverUrl)
					)
				);
		}
	} finally {
		inFlightReleases.delete(releaseId);
	}
}
