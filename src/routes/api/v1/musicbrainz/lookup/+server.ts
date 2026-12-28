import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	CORS_HEADERS,
	buildPublicReadCacheHeaders,
	corsPreflight,
	resolveOptionalViewer
} from '#lib/server/public-api';
import {
	MusicBrainzError,
	lookupMusicBrainz,
	parseMusicBrainzSearchType
} from '#lib/server/musicbrainz';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ request, url, locals }) => {
	const viewer = await resolveOptionalViewer(request, url, locals);
	if (!viewer) {
		return json(
			{ error: 'Authentication required.' },
			{
				status: 401,
				headers: { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' }
			}
		);
	}

	const rawType = url.searchParams.get('type');
	const type = rawType ? parseMusicBrainzSearchType(rawType) : null;
	if (rawType && !type) {
		return json(
			{ error: 'Invalid type. Expected recording, release, release-group, or artist.' },
			{ status: 400, headers: { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' } }
		);
	}

	const mbid = url.searchParams.get('mbid');
	const isrc = url.searchParams.get('isrc');
	const mbUrl = url.searchParams.get('url');

	if (!mbid && !isrc && !mbUrl) {
		return json(
			{ error: 'Provide a MusicBrainz url, mbid, or isrc.' },
			{ status: 400, headers: { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' } }
		);
	}

	try {
		const data = await lookupMusicBrainz({ mbid, type, isrc, url: mbUrl });
		return json(data, { headers: buildPublicReadCacheHeaders(true, 0) });
	} catch (err) {
		if (err instanceof MusicBrainzError) {
			return json(
				{ error: err.message },
				{ status: err.status, headers: { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' } }
			);
		}
		throw err;
	}
};
