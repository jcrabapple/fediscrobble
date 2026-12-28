import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSingleListenDetail } from '#lib/server/entities';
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
	const detail = await getSingleListenDetail(params.id, {
		viewerActorId: viewer?.actor.id ?? null,
		origin: getPublicOrigin(url.origin)
	});

	if (!detail) {
		return json({ error: 'Listen not found' }, { status: 404, headers: CORS_HEADERS });
	}

	return json(detail, {
		headers: buildPublicReadCacheHeaders(Boolean(viewer), 60)
	});
};
