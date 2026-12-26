import type { RequestHandler } from './$types';
import {
	authenticateLbPost,
	deleteLbListen,
	lbCorsPreflight,
	lbError,
	lbJson
} from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

interface DeleteListenBody {
	listened_at?: number;
	recording_msid?: string;
}

export const POST: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateLbPost<DeleteListenBody>(request, url);
	if (auth instanceof Response) return auth;
	const { caller, body } = auth;

	const recordingMsid = typeof body.recording_msid === 'string' ? body.recording_msid.trim() : '';
	if (!recordingMsid) {
		return lbError(400, 'recording_msid is required.');
	}

	const listenedAtSec =
		typeof body.listened_at === 'number' && Number.isFinite(body.listened_at)
			? Math.floor(body.listened_at > 1e11 ? body.listened_at / 1000 : body.listened_at)
			: null;

	await deleteLbListen({
		actorId: caller.actor.id,
		recordingMsid,
		listenedAtSec
	});

	return lbJson({ status: 'ok' });
};
