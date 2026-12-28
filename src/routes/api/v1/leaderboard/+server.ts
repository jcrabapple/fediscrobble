import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getGlobalLeaderboard } from '#lib/server/entities';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ url }) => {
	const period = url.searchParams.get('period');
	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '10', 10);
	const limit = Number.isFinite(rawLimit) ? rawLimit : 10;

	const data = await getGlobalLeaderboard({ period, limit });

	return json(data, {
		headers: {
			...CORS_HEADERS,
			'Cache-Control': 'public, max-age=60'
		}
	});
};
