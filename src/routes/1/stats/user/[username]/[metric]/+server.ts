import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getLbListeningActivity,
	getLbStatsEntries,
	LB_CORS_HEADERS,
	lbCorsPreflight,
	normalizeLbRange,
	resolveLbTargetAndVisibilities
} from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

export const GET: RequestHandler = async ({ params, request, url }) => {
	const metric = params.metric;
	if (
		metric !== 'artists' &&
		metric !== 'releases' &&
		metric !== 'recordings' &&
		metric !== 'listening-activity'
	) {
		return json(
			{ code: 404, error: `Unsupported stats endpoint: ${metric}` },
			{ status: 404, headers: LB_CORS_HEADERS }
		);
	}

	const target = await resolveLbTargetAndVisibilities(params.username, request, url);
	if (!target) {
		return json(
			{ code: 404, error: `Cannot find user: ${params.username}` },
			{ status: 404, headers: LB_CORS_HEADERS }
		);
	}

	const range = normalizeLbRange(url.searchParams.get('range'));

	if (metric === 'listening-activity') {
		const activity = await getLbListeningActivity({
			actorId: target.actor.id,
			visibilities: target.visibilities,
			range
		});
		return json(activity, { headers: LB_CORS_HEADERS });
	}

	const countRaw = Number.parseInt(url.searchParams.get('count') ?? '25', 10);
	const offsetRaw = Number.parseInt(url.searchParams.get('offset') ?? '0', 10);
	const count = Number.isFinite(countRaw) && countRaw > 0 ? countRaw : 25;
	const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

	const stats = await getLbStatsEntries({
		actorId: target.actor.id,
		visibilities: target.visibilities,
		type: metric,
		range,
		count,
		offset
	});

	return json(stats, { headers: LB_CORS_HEADERS });
};
