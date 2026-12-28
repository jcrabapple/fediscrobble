import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	CORS_HEADERS,
	buildPublicReadCacheHeaders,
	corsPreflight,
	resolveOptionalViewer,
	resolvePublicActor
} from '#lib/server/public-api';
import { isAcceptedFollower } from '#lib/server/social';
import { getProfileChartPageWithDeltas } from '#lib/server/reports';
import { parseStatsPeriod, type StatsPeriod } from '#lib/stats-period';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, request, url, locals }) => {
	const rawCategory = (url.searchParams.get('category') ?? 'artists').trim();
	if (rawCategory !== 'artists' && rawCategory !== 'albums' && rawCategory !== 'tracks') {
		return json(
			{ error: 'Invalid chart category. Expected artists, albums, or tracks.' },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const resolved = await resolvePublicActor(decodeURIComponent(params.handle ?? ''));
	if (!resolved) {
		return json({ error: 'Actor not found.' }, { status: 404, headers: CORS_HEADERS });
	}

	const viewer = await resolveOptionalViewer(request, url, locals);
	const includeFollowersOnly =
		Boolean(viewer && viewer.actor.id === resolved.actor.id) ||
		(await isAcceptedFollower(viewer?.actor.id ?? null, resolved.actor.id));

	const period: StatsPeriod = parseStatsPeriod(url.searchParams.get('period'));
	const rawPage = Number.parseInt(url.searchParams.get('page') || '1', 10);
	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '25', 10);
	const includeDeltas = url.searchParams.get('include_deltas') === '1';

	const page = await getProfileChartPageWithDeltas(resolved.actor.id, {
		category: rawCategory,
		period,
		page: Number.isFinite(rawPage) ? rawPage : 1,
		pageSize: Number.isFinite(rawLimit) ? rawLimit : 25,
		includeFollowersOnly,
		includeDeltas
	});

	return json(
		{
			actor: {
				handle: resolved.actor.handle,
				username: resolved.username,
				display_name: resolved.actor.displayName || resolved.actor.handle
			},
			...page
		},
		{ headers: buildPublicReadCacheHeaders(Boolean(viewer) || includeFollowersOnly, 60) }
	);
};
