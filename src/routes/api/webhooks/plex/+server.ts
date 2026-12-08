import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	extractAuthToken,
	findAccountByScrobbleToken,
	recordScrobble,
	updateNowPlaying
} from '#lib/server/scrobble';

interface PlexWebhookPayload {
	event?: string;
	Metadata?: {
		type?: string;
		title?: string;
		grandparentTitle?: string;
		parentTitle?: string;
		originalTitle?: string;
		duration?: number;
	};
}

export const POST: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		return json({ error: 'Missing token' }, { status: 401 });
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		return json({ error: 'Invalid token' }, { status: 401 });
	}

	let payload: PlexWebhookPayload;
	const contentType = request.headers.get('content-type') || '';

	try {
		if (contentType.includes('multipart/form-data')) {
			const formData = await request.formData();
			const raw = formData.get('payload');
			if (typeof raw !== 'string') {
				return json({ error: 'Missing Plex payload field' }, { status: 400 });
			}
			payload = JSON.parse(raw) as PlexWebhookPayload;
		} else {
			payload = (await request.json()) as PlexWebhookPayload;
		}
	} catch {
		return json({ error: 'Invalid Plex payload JSON' }, { status: 400 });
	}

	if (payload.Metadata?.type !== 'track') {
		return json({ status: 'ignored', reason: 'not_a_track' });
	}

	const trackName = payload.Metadata.title?.trim();
	const artistName = (payload.Metadata.originalTitle || payload.Metadata.grandparentTitle)?.trim();
	const albumName = payload.Metadata.parentTitle?.trim() || '';
	const durationMs =
		typeof payload.Metadata.duration === 'number' ? payload.Metadata.duration : null;

	if (!trackName || !artistName) {
		return json({ status: 'ignored', reason: 'missing_metadata' });
	}

	if (payload.event === 'media.play' || payload.event === 'media.resume') {
		await updateNowPlaying(match.actor.id, {
			trackName,
			artistName,
			albumName,
			durationMs,
			visibility: (match.account.defaultVisibility || 'public') as
				'public' | 'unlisted' | 'followers'
		});
		return json({ status: 'ok', action: 'now_playing' });
	}

	if (payload.event === 'media.scrobble') {
		const result = await recordScrobble(match.actor.id, {
			trackName,
			artistName,
			albumName,
			durationMs,
			source: 'plex',
			visibility: (match.account.defaultVisibility || 'public') as
				'public' | 'unlisted' | 'followers'
		});
		return json({ status: 'ok', action: result.status });
	}

	return json({ status: 'ignored', reason: 'unhandled_event' });
};
