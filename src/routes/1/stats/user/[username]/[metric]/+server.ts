import type { RequestHandler } from './$types';
import {
	getLbListeningActivity,
	getLbStatsEntries,
	lbCorsPreflight,
	lbError,
	lbJson,
	normalizeLbRange,
	parseLbPagination,
	requireLbUser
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
		return lbError(404, `Unsupported stats endpoint: ${metric}`);
	}

	const target = await requireLbUser(params.username, request, url);
	if (target instanceof Response) return target;

	const range = normalizeLbRange(url.searchParams.get('range'));

	if (metric === 'listening-activity') {
		const activity = await getLbListeningActivity({
			actorId: target.actor.id,
			visibilities: target.visibilities,
			range
		});
		return lbJson(activity);
	}

	const { count, offset } = parseLbPagination(url);

	const stats = await getLbStatsEntries({
		actorId: target.actor.id,
		visibilities: target.visibilities,
		type: metric,
		range,
		count,
		offset
	});

	return lbJson(stats);
};
