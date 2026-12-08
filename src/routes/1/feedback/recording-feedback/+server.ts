import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LB_CORS_HEADERS, lbCorsPreflight, recordLbFeedback } from '#lib/server/listenbrainz';
import { extractAuthToken, findAccountByScrobbleToken } from '#lib/server/scrobble';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

interface RecordingFeedbackBody {
	recording_mbid?: string | null;
	recording_msid?: string | null;
	score?: number;
	track_metadata?: {
		artist_name?: string;
		track_name?: string;
		release_name?: string | null;
		additional_info?: {
			duration_ms?: number | null;
			release_mbid?: string | null;
		} | null;
	} | null;
}

export const POST: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		return json(
			{ code: 401, error: 'Missing authorization token.' },
			{ status: 401, headers: LB_CORS_HEADERS }
		);
	}

	const caller = await findAccountByScrobbleToken(token);
	if (!caller) {
		return json(
			{ code: 401, error: 'Invalid authorization token.' },
			{ status: 401, headers: LB_CORS_HEADERS }
		);
	}

	let body: RecordingFeedbackBody;
	try {
		body = (await request.json()) as RecordingFeedbackBody;
	} catch {
		return json(
			{ code: 400, error: 'Invalid JSON body.' },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
	}

	const recordingMbid =
		typeof body.recording_mbid === 'string' && body.recording_mbid.trim()
			? body.recording_mbid.trim()
			: null;
	const recordingMsid =
		typeof body.recording_msid === 'string' && body.recording_msid.trim()
			? body.recording_msid.trim()
			: null;
	const score = body.score;

	if (!recordingMbid && !recordingMsid) {
		return json(
			{ code: 400, error: 'recording_mbid or recording_msid is required.' },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
	}

	if (score !== -1 && score !== 0 && score !== 1) {
		return json(
			{ code: 400, error: 'score must be -1, 0, or 1.' },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
	}

	await recordLbFeedback({
		actorId: caller.actor.id,
		recordingMbid,
		recordingMsid,
		score,
		trackMetadata: body.track_metadata ?? null
	});

	return json({ status: 'ok' }, { headers: LB_CORS_HEADERS });
};
