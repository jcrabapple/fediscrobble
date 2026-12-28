import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getAlbumEntityInfo, parseEntityPeriod } from '#lib/server/entities';
import { getPublicOrigin } from '#lib/server/federation';
import {
	CORS_HEADERS,
	buildPublicReadCacheHeaders,
	corsPreflight,
	resolveOptionalViewer
} from '#lib/server/public-api';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, url, request, locals }) => {
	const viewer = await resolveOptionalViewer(request, url, locals);
	const period = parseEntityPeriod(url.searchParams.get('period'));
	const rawRecentLimit = Number.parseInt(url.searchParams.get('recent_limit') || '20', 10);
	const recentLimit = Number.isFinite(rawRecentLimit) ? rawRecentLimit : 20;

	const data = await getAlbumEntityInfo(params.artist, params.album, {
		period,
		recentLimit,
		viewerActorId: viewer?.actor.id ?? null,
		origin: getPublicOrigin(url.origin)
	});

	if (!data) {
		return json({ error: 'Album not found' }, { status: 404, headers: CORS_HEADERS });
	}

	return json(data, {
		headers: buildPublicReadCacheHeaders(Boolean(viewer), 60)
	});
};
