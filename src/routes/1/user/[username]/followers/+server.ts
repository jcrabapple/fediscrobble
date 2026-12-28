import type { RequestHandler } from './$types';
import { getLbFollowers, lbCorsPreflight, lbJson, requireLbUser } from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

export const GET: RequestHandler = async ({ params, request, url }) => {
	const target = await requireLbUser(params.username, request, url);
	if (target instanceof Response) return target;

	const data = await getLbFollowers(target.actor.id, target.username);
	return lbJson(data);
};
