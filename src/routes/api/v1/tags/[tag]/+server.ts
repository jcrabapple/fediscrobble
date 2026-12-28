import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';
import { getTagDetail, parseTagEntityType } from '#lib/server/tags';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, url }) => {
	const rawTag = params.tag ?? '';
	const rawType = (url.searchParams.get('entity_type') ?? 'all').trim();
	const entityType = rawType === 'all' ? 'all' : parseTagEntityType(rawType);
	if (!entityType) {
		return json(
			{ error: 'Invalid entity_type. Expected all, artist, album, or track.' },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '25', 10);
	const rawOffset = Number.parseInt(url.searchParams.get('offset') || '0', 10);
	const limit = Number.isFinite(rawLimit) ? rawLimit : 25;
	const offset = Number.isFinite(rawOffset) ? rawOffset : 0;

	const detail = await getTagDetail(rawTag, { entityType, limit, offset });
	if (!detail.normalized_tag || detail.total_count === 0) {
		return json({ error: 'Tag not found.' }, { status: 404, headers: CORS_HEADERS });
	}

	return json(detail, {
		headers: {
			...CORS_HEADERS,
			'Cache-Control': 'public, max-age=60'
		}
	});
};
