import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	CORS_HEADERS,
	buildPublicReadCacheHeaders,
	corsPreflight,
	resolveOptionalViewer,
	resolvePublicActor
} from '#lib/server/public-api';
import { getActorNeighbors, parseNeighborsPeriod } from '#lib/server/reports';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, request, url, locals }) => {
	const resolved = await resolvePublicActor(decodeURIComponent(params.handle ?? ''));
	if (!resolved) {
		return json({ error: 'Actor not found.' }, { status: 404, headers: CORS_HEADERS });
	}

	const viewer = await resolveOptionalViewer(request, url, locals);
	const period = parseNeighborsPeriod(url.searchParams.get('period'));
	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '10', 10);
	const limit = Number.isFinite(rawLimit) ? rawLimit : 10;

	const neighbors = await getActorNeighbors(resolved.actor.id, { period, limit });

	return json(
		{
			actor: {
				handle: resolved.actor.handle,
				username: resolved.username,
				display_name: resolved.actor.displayName || resolved.actor.handle
			},
			...neighbors
		},
		{ headers: buildPublicReadCacheHeaders(Boolean(viewer), 60) }
	);
};
