import { json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { nowPlaying } from '#lib/server/db/schema';
import {
	extractAuthToken,
	findAccountByScrobbleToken,
	recordScrobble,
	updateNowPlaying
} from '#lib/server/scrobble';

export const trailingSlash = 'ignore';

interface PlexWebhookPayload {
	event?: string;
	owner?: boolean;
	Account?: {
		id?: number;
		title?: string;
	};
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
			if (typeof raw === 'string') {
				payload = JSON.parse(raw) as PlexWebhookPayload;
			} else if (raw instanceof Blob) {
				payload = JSON.parse(await raw.text()) as PlexWebhookPayload;
			} else {
				return json({ error: 'Missing Plex payload field' }, { status: 400 });
			}
		} else {
			payload = (await request.json()) as PlexWebhookPayload;
		}
	} catch {
		return json({ error: 'Invalid Plex payload JSON' }, { status: 400 });
	}

	// Prevent shared/managed Plex users from polluting the server owner's scrobbles
	const expectedUser = url.searchParams.get('user')?.trim().toLowerCase() || null;
	if (expectedUser) {
		const accountTitle = payload.Account?.title?.trim().toLowerCase() || '';
		if (accountTitle !== expectedUser) {
			return json({ status: 'ignored', reason: 'different_plex_user' });
		}
	} else if (payload.owner === false) {
		return json({ status: 'ignored', reason: 'not_server_owner' });
	}

	if (payload.Metadata?.type !== 'track') {
		return json({ status: 'ignored', reason: 'not_a_track' });
	}

	if (payload.event === 'media.stop' || payload.event === 'media.pause') {
		await db.delete(nowPlaying).where(eq(nowPlaying.actorId, match.actor.id));
		return json({ status: 'ok', action: 'cleared_now_playing' });
	}

	const trackName = payload.Metadata.title?.trim();
	const originalTitle = payload.Metadata.originalTitle?.trim() || '';
	const grandparentTitle = payload.Metadata.grandparentTitle?.trim() || '';
	const artistName = originalTitle || grandparentTitle || '';
	const albumArtist =
		originalTitle && grandparentTitle && originalTitle !== grandparentTitle
			? grandparentTitle
			: null;
	const albumName = payload.Metadata.parentTitle?.trim() || '';
	const durationMs =
		typeof payload.Metadata.duration === 'number' &&
		Number.isFinite(payload.Metadata.duration) &&
		payload.Metadata.duration > 0
			? Math.round(payload.Metadata.duration)
			: null;

	if (!trackName || !artistName) {
		return json({ status: 'ignored', reason: 'missing_metadata' });
	}

	if (payload.event === 'media.play' || payload.event === 'media.resume') {
		await updateNowPlaying(match.actor.id, {
			trackName,
			artistName,
			albumName,
			...(albumArtist ? { albumArtist } : {}),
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
			...(albumArtist ? { albumArtist } : {}),
			durationMs,
			source: 'plex',
			visibility: (match.account.defaultVisibility || 'public') as
				'public' | 'unlisted' | 'followers'
		});
		return json({ status: 'ok', action: result.status });
	}

	return json({ status: 'ignored', reason: 'unhandled_event' });
};
