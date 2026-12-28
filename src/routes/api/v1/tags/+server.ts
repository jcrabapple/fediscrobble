import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';
import { getGlobalTagCloud } from '#lib/server/tags';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ url }) => {
	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '100', 10);
	const limit = Number.isFinite(rawLimit) ? rawLimit : 100;
	const query = url.searchParams.get('q');

	const cloud = await getGlobalTagCloud({ limit, query });
	return json(
		{ total_tags: cloud.totalTags, tags: cloud.tags },
		{
			headers: {
				...CORS_HEADERS,
				'Cache-Control': 'public, max-age=60'
			}
		}
	);
};
