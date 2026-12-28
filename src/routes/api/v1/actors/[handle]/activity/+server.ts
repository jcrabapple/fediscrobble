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
import { getActorActivity, parseTzOffsetMinutes } from '#lib/server/reports';
import { parseStatsPeriod } from '#lib/stats-period';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, request, url, locals }) => {
	const resolved = await resolvePublicActor(decodeURIComponent(params.handle ?? ''));
	if (!resolved) {
		return json({ error: 'Actor not found.' }, { status: 404, headers: CORS_HEADERS });
	}

	const viewer = await resolveOptionalViewer(request, url, locals);
	const includeFollowersOnly =
		Boolean(viewer && viewer.actor.id === resolved.actor.id) ||
		(await isAcceptedFollower(viewer?.actor.id ?? null, resolved.actor.id));

	const period = parseStatsPeriod(url.searchParams.get('period'));
	const tzOffsetMinutes = parseTzOffsetMinutes(url.searchParams.get('tz_offset'));

	const activity = await getActorActivity(resolved.actor.id, {
		period,
		tzOffsetMinutes,
		includeFollowersOnly
	});

	return json(activity, {
		headers: buildPublicReadCacheHeaders(Boolean(viewer) || includeFollowersOnly, 60)
	});
};
