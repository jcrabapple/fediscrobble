import type { RequestHandler } from './$types';
import {
	authenticateLbPost,
	lbCorsPreflight,
	lbError,
	lbJson,
	recordLbFeedback
} from '#lib/server/listenbrainz';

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
			fediscrobble_visibility?: 'public' | 'unlisted' | 'followers' | null;
		} | null;
	} | null;
}

export const POST: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateLbPost<RecordingFeedbackBody>(request, url);
	if (auth instanceof Response) return auth;
	const { caller, body } = auth;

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
		return lbError(400, 'recording_mbid or recording_msid is required.');
	}

	if (score !== -1 && score !== 0 && score !== 1) {
		return lbError(400, 'score must be -1, 0, or 1.');
	}

	await recordLbFeedback({
		actorId: caller.actor.id,
		recordingMbid,
		recordingMsid,
		score,
		trackMetadata: body.track_metadata ?? null
	});

	return lbJson({ status: 'ok' });
};
