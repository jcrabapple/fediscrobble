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
import { getActorReport, parseTzOffsetMinutes } from '#lib/server/reports';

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

	const report = await getActorReport(resolved.actor.id, {
		period: url.searchParams.get('period'),
		ref: url.searchParams.get('ref'),
		tzOffsetMinutes: parseTzOffsetMinutes(url.searchParams.get('tz_offset')),
		includeFollowersOnly
	});

	return json(
		{
			actor: {
				handle: resolved.actor.handle,
				username: resolved.username,
				display_name: resolved.actor.displayName || resolved.actor.handle
			},
			...report
		},
		{ headers: buildPublicReadCacheHeaders(Boolean(viewer) || includeFollowersOnly, 60) }
	);
};
