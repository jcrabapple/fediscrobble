import type { RequestHandler } from './$types';
import {
	authenticateLbPost,
	lbCorsPreflight,
	lbError,
	lbJson,
	makeSyntheticMsid
} from '#lib/server/listenbrainz';
import { parseAccountPrefs } from '#lib/server/scheduler';
import {
	recordScrobble,
	recordScrobblesBatch,
	type ArtistMbidCredit,
	type ScrobbleVisibility,
	updateNowPlaying
} from '#lib/server/scrobble';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

const MAX_IMPORT_BATCH = 1000;

interface ListenBrainzAdditionalInfo {
	duration_ms?: number;
	duration?: number;
	album_artist?: string;
	release_mbid?: string;
	recording_mbid?: string;
	track_mbid?: string;
	artist_mbids?: string[];
	isrc?: string;
	origin_url?: string;
	media_player?: string;
	music_service?: string;
	submission_client?: string;
	fediscrobble_visibility?: ScrobbleVisibility;
}

interface ListenBrainzMbidMapping {
	release_mbid?: string;
	recording_mbid?: string;
	artist_mbids?: string[];
	artists?: Array<{
		artist_credit_name?: string;
		artist_mbid?: string;
	}>;
}

interface ListenBrainzPayloadItem {
	listened_at?: number;
	track_metadata?: {
		artist_name?: string;
		album_artist?: string;
		track_name?: string;
		release_name?: string;
		additional_info?: ListenBrainzAdditionalInfo;
		mbid_mapping?: ListenBrainzMbidMapping;
	};
}

interface SubmitListensBody {
	listen_type?: 'single' | 'playing_now' | 'import';
	payload?: ListenBrainzPayloadItem[];
}

function extractDurationMs(info?: ListenBrainzAdditionalInfo): number | null {
	if (!info) return null;
	if (
		typeof info.duration_ms === 'number' &&
		Number.isFinite(info.duration_ms) &&
		info.duration_ms > 0
	) {
		return Math.min(Math.round(info.duration_ms), 24 * 60 * 60 * 1000);
	}
	if (typeof info.duration === 'number' && Number.isFinite(info.duration) && info.duration > 0) {
		return Math.min(Math.round(info.duration * 1000), 24 * 60 * 60 * 1000);
	}
	return null;
}

function parseListenedAtEpoch(raw: unknown): Date | null {
	if (raw === undefined || raw === null) return new Date();
	if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
	const ms = raw > 1e11 ? raw : raw * 1000;
	const date = new Date(ms);
	if (Number.isNaN(date.getTime())) return null;
	const maxFutureMs = Date.now() + 10 * 60 * 1000;
	return date.getTime() > maxFutureMs ? new Date() : date;
}

function cleanOptionalMbid(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	return trimmed ? trimmed : null;
}

function extractAlbumArtist(meta?: ListenBrainzPayloadItem['track_metadata']): string | null {
	const raw = meta?.album_artist ?? meta?.additional_info?.album_artist;
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	return trimmed ? trimmed.slice(0, 300) : null;
}

function extractArtistMbids(
	raw: unknown,
	artistName: string,
	mapping?: ListenBrainzMbidMapping
): ArtistMbidCredit[] | null {
	if (Array.isArray(mapping?.artists) && mapping.artists.length > 0) {
		const mapped: ArtistMbidCredit[] = [];
		for (const entry of mapping.artists.slice(0, 20)) {
			const mbid = cleanOptionalMbid(entry?.artist_mbid);
			const creditName =
				typeof entry?.artist_credit_name === 'string' && entry.artist_credit_name.trim()
					? entry.artist_credit_name.trim()
					: '';
			if (!mbid) continue;
			mapped.push({ name: creditName || artistName, mbid });
		}
		if (mapped.length > 0) return mapped;
	}

	const sourceMbids = Array.isArray(raw)
		? raw
		: Array.isArray(mapping?.artist_mbids)
			? mapping.artist_mbids
			: null;
	if (!sourceMbids) return null;

	const cleanMbids: string[] = [];
	for (const entry of sourceMbids.slice(0, 20)) {
		if (typeof entry !== 'string') continue;
		const trimmed = entry.trim();
		if (trimmed) cleanMbids.push(trimmed);
	}
	if (cleanMbids.length === 0) return null;

	if (cleanMbids.length === 1) {
		return [{ name: artistName, mbid: cleanMbids[0] }];
	}

	// Never duplicate the combined artist_name string onto every MBID in a multi-artist credit.
	return cleanMbids.map((mbid, idx) => ({
		name: idx === 0 ? artistName : `Artist ${idx + 1}`,
		mbid
	}));
}

function extractOriginUrl(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'https:') return null;
		return parsed.href;
	} catch {
		return null;
	}
}

function extractMediaPlayer(info?: ListenBrainzAdditionalInfo): string | null {
	const raw = info?.media_player ?? info?.music_service;
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	return trimmed ? trimmed.slice(0, 120) : null;
}

function resolveVisibility(raw: unknown, fallback: ScrobbleVisibility): ScrobbleVisibility {
	if (raw === 'public' || raw === 'unlisted' || raw === 'followers') {
		return raw;
	}
	return fallback;
}

export const POST: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateLbPost<SubmitListensBody>(request, url);
	if (auth instanceof Response) return auth;
	const { caller: match, body } = auth;

	const listenType = body.listen_type;
	const payload = body.payload;

	if (!listenType || !['single', 'playing_now', 'import'].includes(listenType)) {
		return lbError(400, 'Invalid listen_type.');
	}

	if (!Array.isArray(payload) || payload.length === 0) {
		return lbError(400, 'Payload must be a non-empty array.');
	}

	if ((listenType === 'single' || listenType === 'playing_now') && payload.length !== 1) {
		return lbError(400, `${listenType} requires exactly 1 item in payload.`);
	}

	if (payload.length > MAX_IMPORT_BATCH) {
		return lbError(400, `Payload exceeds maximum batch size (${MAX_IMPORT_BATCH}).`);
	}

	const defaultVisibility = (match.account.defaultVisibility || 'public') as
		'public' | 'unlisted' | 'followers';

	if (listenType === 'playing_now') {
		const meta = payload[0]?.track_metadata;
		if (
			typeof meta?.artist_name !== 'string' ||
			!meta.artist_name.trim() ||
			typeof meta?.track_name !== 'string' ||
			!meta.track_name.trim()
		) {
			return lbError(400, 'track_metadata.artist_name and track_name are required.');
		}
		const vis = resolveVisibility(meta.additional_info?.fediscrobble_visibility, defaultVisibility);
		await updateNowPlaying(match.actor.id, {
			artistName: meta.artist_name,
			trackName: meta.track_name,
			albumName: typeof meta.release_name === 'string' ? meta.release_name : '',
			durationMs: extractDurationMs(meta.additional_info),
			releaseMbid: cleanOptionalMbid(meta.additional_info?.release_mbid),
			visibility: vis
		});
		return lbJson({
			status: 'ok',
			recording_msid: makeSyntheticMsid(meta.artist_name, meta.track_name)
		});
	}

	// Pre-validate entire batch before mutating DB
	const validatedItems: Array<{
		artistName: string;
		trackName: string;
		albumName: string;
		albumArtist: string | null;
		durationMs: number | null;
		releaseMbid: string | null;
		recordingMbid: string | null;
		trackMbId: string | null;
		artistMbids: ArtistMbidCredit[] | null;
		isrc: string | null;
		originUrl: string | null;
		mediaPlayer: string | null;
		listenedAt: Date;
		source: string;
		visibility: ScrobbleVisibility;
	}> = [];

	for (const item of payload) {
		const meta = item?.track_metadata;
		if (
			typeof meta?.artist_name !== 'string' ||
			!meta.artist_name.trim() ||
			typeof meta?.track_name !== 'string' ||
			!meta.track_name.trim()
		) {
			return lbError(400, 'Each payload item requires track_metadata.artist_name and track_name.');
		}
		const listenedAt = parseListenedAtEpoch(item.listened_at);
		if (!listenedAt) {
			return lbError(400, 'Invalid listened_at timestamp.');
		}
		const mapping = meta.mbid_mapping;
		validatedItems.push({
			artistName: meta.artist_name,
			trackName: meta.track_name,
			albumName: typeof meta.release_name === 'string' ? meta.release_name : '',
			albumArtist: extractAlbumArtist(meta),
			durationMs: extractDurationMs(meta.additional_info),
			releaseMbid:
				cleanOptionalMbid(meta.additional_info?.release_mbid) ??
				cleanOptionalMbid(mapping?.release_mbid),
			recordingMbid:
				cleanOptionalMbid(meta.additional_info?.recording_mbid) ??
				cleanOptionalMbid(mapping?.recording_mbid),
			trackMbId: cleanOptionalMbid(meta.additional_info?.track_mbid),
			artistMbids: extractArtistMbids(
				meta.additional_info?.artist_mbids,
				meta.artist_name,
				mapping
			),
			isrc: cleanOptionalMbid(meta.additional_info?.isrc),
			originUrl: extractOriginUrl(meta.additional_info?.origin_url),
			mediaPlayer: extractMediaPlayer(meta.additional_info),
			listenedAt,
			source:
				typeof meta.additional_info?.submission_client === 'string' &&
				meta.additional_info.submission_client.trim()
					? meta.additional_info.submission_client.trim().slice(0, 80)
					: 'listenbrainz',
			visibility: resolveVisibility(
				meta.additional_info?.fediscrobble_visibility,
				defaultVisibility
			)
		});
	}

	let accepted = 0;
	let skipped = 0;
	let lastScrobbleId: string | null = null;
	const isImport = listenType === 'import';

	if (isImport) {
		const applyRulesOnImport = parseAccountPrefs(match.account.prefsJson).applyEditRulesOnImport;
		const batch = await recordScrobblesBatch(
			match.actor.id,
			validatedItems.map((item) => ({
				...item,
				skipFederation: true,
				skipStream: true
			})),
			{ skipEditRules: !applyRulesOnImport }
		);
		accepted = batch.recorded;
		skipped = batch.duplicates;
		lastScrobbleId = batch.lastScrobbleId;
	} else {
		for (const item of validatedItems) {
			const result = await recordScrobble(match.actor.id, {
				...item,
				skipFederation: false,
				skipStream: false
			});

			if (result.scrobbleId) {
				lastScrobbleId = result.scrobbleId;
			}
			if (result.status === 'recorded') {
				accepted += 1;
			} else {
				skipped += 1;
			}
		}
	}

	return lbJson({
		status: 'ok',
		accepted,
		skipped,
		recording_msid: lastScrobbleId
	});
};
