import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LB_CORS_HEADERS, lbCorsPreflight, makeSyntheticMsid } from '#lib/server/listenbrainz';
import {
	extractAuthToken,
	findAccountByScrobbleToken,
	recordScrobble,
	recordScrobblesBatch,
	type ScrobbleVisibility,
	updateNowPlaying
} from '#lib/server/scrobble';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

const MAX_IMPORT_BATCH = 1000;

interface ListenBrainzAdditionalInfo {
	duration_ms?: number;
	duration?: number;
	release_mbid?: string;
	recording_mbid?: string;
	submission_client?: string;
	fediscrobble_visibility?: ScrobbleVisibility;
}

interface ListenBrainzPayloadItem {
	listened_at?: number;
	track_metadata?: {
		artist_name?: string;
		track_name?: string;
		release_name?: string;
		additional_info?: ListenBrainzAdditionalInfo;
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

function resolveVisibility(raw: unknown, fallback: ScrobbleVisibility): ScrobbleVisibility {
	if (raw === 'public' || raw === 'unlisted' || raw === 'followers') {
		return raw;
	}
	return fallback;
}

export const POST: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		return json(
			{ code: 401, error: 'Missing authorization token.' },
			{ status: 401, headers: LB_CORS_HEADERS }
		);
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		return json(
			{ code: 401, error: 'Invalid authorization token.' },
			{ status: 401, headers: LB_CORS_HEADERS }
		);
	}

	let body: SubmitListensBody;
	try {
		body = (await request.json()) as SubmitListensBody;
	} catch {
		return json(
			{ code: 400, error: 'Invalid JSON body.' },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
	}

	const listenType = body.listen_type;
	const payload = body.payload;

	if (!listenType || !['single', 'playing_now', 'import'].includes(listenType)) {
		return json(
			{ code: 400, error: 'Invalid listen_type.' },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
	}

	if (!Array.isArray(payload) || payload.length === 0) {
		return json(
			{ code: 400, error: 'Payload must be a non-empty array.' },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
	}

	if ((listenType === 'single' || listenType === 'playing_now') && payload.length !== 1) {
		return json(
			{ code: 400, error: `${listenType} requires exactly 1 item in payload.` },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
	}

	if (payload.length > MAX_IMPORT_BATCH) {
		return json(
			{ code: 400, error: `Payload exceeds maximum batch size (${MAX_IMPORT_BATCH}).` },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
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
			return json(
				{ code: 400, error: 'track_metadata.artist_name and track_name are required.' },
				{ status: 400, headers: LB_CORS_HEADERS }
			);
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
		return json(
			{
				status: 'ok',
				recording_msid: makeSyntheticMsid(meta.artist_name, meta.track_name)
			},
			{ headers: LB_CORS_HEADERS }
		);
	}

	// Pre-validate entire batch before mutating DB
	const validatedItems: Array<{
		artistName: string;
		trackName: string;
		albumName: string;
		durationMs: number | null;
		releaseMbid: string | null;
		recordingMbid: string | null;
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
			return json(
				{
					code: 400,
					error: 'Each payload item requires track_metadata.artist_name and track_name.'
				},
				{ status: 400, headers: LB_CORS_HEADERS }
			);
		}
		const listenedAt = parseListenedAtEpoch(item.listened_at);
		if (!listenedAt) {
			return json(
				{ code: 400, error: 'Invalid listened_at timestamp.' },
				{ status: 400, headers: LB_CORS_HEADERS }
			);
		}
		validatedItems.push({
			artistName: meta.artist_name,
			trackName: meta.track_name,
			albumName: typeof meta.release_name === 'string' ? meta.release_name : '',
			durationMs: extractDurationMs(meta.additional_info),
			releaseMbid: cleanOptionalMbid(meta.additional_info?.release_mbid),
			recordingMbid: cleanOptionalMbid(meta.additional_info?.recording_mbid),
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
		const batch = await recordScrobblesBatch(
			match.actor.id,
			validatedItems.map((item) => ({
				...item,
				skipFederation: true,
				skipStream: true
			}))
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

	return json(
		{
			status: 'ok',
			accepted,
			skipped,
			recording_msid: lastScrobbleId
		},
		{ headers: LB_CORS_HEADERS }
	);
};
