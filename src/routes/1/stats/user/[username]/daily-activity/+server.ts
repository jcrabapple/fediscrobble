import type { RequestHandler } from './$types';
import {
	getLbDailyActivity,
	lbCorsPreflight,
	lbJson,
	normalizeLbRange,
	requireLbUser
} from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

export const GET: RequestHandler = async ({ params, request, url }) => {
	const target = await requireLbUser(params.username, request, url);
	if (target instanceof Response) return target;

	const range = normalizeLbRange(url.searchParams.get('range'));
	const data = await getLbDailyActivity({
		actorId: target.actor.id,
		visibilities: target.visibilities,
		range
	});
	return lbJson(data);
};
