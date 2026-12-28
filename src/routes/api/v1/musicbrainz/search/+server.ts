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
	parseMusicBrainzSearchType,
	searchMusicBrainz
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

	const type = parseMusicBrainzSearchType(url.searchParams.get('type'));
	if (!type) {
		return json(
			{ error: 'Invalid type. Expected recording, release, release-group, or artist.' },
			{ status: 400, headers: { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' } }
		);
	}

	const q = (url.searchParams.get('q') ?? '').trim();
	if (!q) {
		return json(
			{ error: 'Query parameter "q" is required.' },
			{ status: 400, headers: { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' } }
		);
	}

	const artist = url.searchParams.get('artist');
	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '10', 10);
	const limit = Number.isFinite(rawLimit) ? rawLimit : 10;

	try {
		const data = await searchMusicBrainz({ type, query: q, artist, limit });
		return json(data, {
			headers: buildPublicReadCacheHeaders(true, 0)
		});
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
