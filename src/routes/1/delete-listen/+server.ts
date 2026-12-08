import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { deleteLbListen, LB_CORS_HEADERS, lbCorsPreflight } from '#lib/server/listenbrainz';
import { extractAuthToken, findAccountByScrobbleToken } from '#lib/server/scrobble';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

interface DeleteListenBody {
	listened_at?: number;
	recording_msid?: string;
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

	let body: DeleteListenBody;
	try {
		body = (await request.json()) as DeleteListenBody;
	} catch {
		return json(
			{ code: 400, error: 'Invalid JSON body.' },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
	}

	const recordingMsid = typeof body.recording_msid === 'string' ? body.recording_msid.trim() : '';
	if (!recordingMsid) {
		return json(
			{ code: 400, error: 'recording_msid is required.' },
			{ status: 400, headers: LB_CORS_HEADERS }
		);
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

	return json({ status: 'ok' }, { headers: LB_CORS_HEADERS });
};
