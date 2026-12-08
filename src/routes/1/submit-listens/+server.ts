import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	extractAuthToken,
	findAccountByScrobbleToken,
	recordScrobble,
	updateNowPlaying
} from '#lib/server/scrobble';

interface ListenBrainzAdditionalInfo {
	duration_ms?: number;
	duration?: number;
	release_mbid?: string;
	recording_mbid?: string;
	submission_client?: string;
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
	if (typeof info.duration_ms === 'number' && Number.isFinite(info.duration_ms)) {
		return Math.round(info.duration_ms);
	}
	if (typeof info.duration === 'number' && Number.isFinite(info.duration)) {
		return Math.round(info.duration * 1000);
	}
	return null;
}

export const POST: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		return json({ code: 401, error: 'Missing authorization token.' }, { status: 401 });
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		return json({ code: 401, error: 'Invalid authorization token.' }, { status: 401 });
	}

	let body: SubmitListensBody;
	try {
		body = (await request.json()) as SubmitListensBody;
	} catch {
		return json({ code: 400, error: 'Invalid JSON body.' }, { status: 400 });
	}

	const listenType = body.listen_type;
	const payload = body.payload;

	if (!listenType || !['single', 'playing_now', 'import'].includes(listenType)) {
		return json({ code: 400, error: 'Invalid listen_type.' }, { status: 400 });
	}

	if (!Array.isArray(payload) || payload.length === 0) {
		return json({ code: 400, error: 'Payload must be a non-empty array.' }, { status: 400 });
	}

	if ((listenType === 'single' || listenType === 'playing_now') && payload.length !== 1) {
		return json(
			{ code: 400, error: `${listenType} requires exactly 1 item in payload.` },
			{ status: 400 }
		);
	}

	const defaultVisibility = (match.account.defaultVisibility || 'public') as
		'public' | 'unlisted' | 'followers';

	if (listenType === 'playing_now') {
		const meta = payload[0]?.track_metadata;
		if (!meta?.artist_name?.trim() || !meta?.track_name?.trim()) {
			return json(
				{ code: 400, error: 'track_metadata.artist_name and track_name are required.' },
				{ status: 400 }
			);
		}
		await updateNowPlaying(match.actor.id, {
			artistName: meta.artist_name,
			trackName: meta.track_name,
			albumName: meta.release_name ?? '',
			durationMs: extractDurationMs(meta.additional_info),
			releaseMbid: meta.additional_info?.release_mbid ?? null,
			visibility: defaultVisibility
		});
		return json({ status: 'ok' });
	}

	let accepted = 0;
	let skipped = 0;

	for (const item of payload) {
		const meta = item.track_metadata;
		if (!meta?.artist_name?.trim() || !meta?.track_name?.trim()) {
			return json(
				{
					code: 400,
					error: 'Each payload item requires track_metadata.artist_name and track_name.'
				},
				{ status: 400 }
			);
		}

		const listenedAt =
			typeof item.listened_at === 'number' && Number.isFinite(item.listened_at)
				? new Date(item.listened_at * 1000)
				: new Date();

		const result = await recordScrobble(match.actor.id, {
			artistName: meta.artist_name,
			trackName: meta.track_name,
			albumName: meta.release_name ?? '',
			durationMs: extractDurationMs(meta.additional_info),
			releaseMbid: meta.additional_info?.release_mbid ?? null,
			recordingMbid: meta.additional_info?.recording_mbid ?? null,
			listenedAt,
			source: meta.additional_info?.submission_client || 'listenbrainz',
			visibility: defaultVisibility
		});

		if (result.status === 'recorded') {
			accepted += 1;
		} else {
			skipped += 1;
		}
	}

	return json({ status: 'ok', accepted, skipped });
};
