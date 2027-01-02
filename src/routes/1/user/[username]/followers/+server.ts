import type { RequestHandler } from './$types';
import { getLbFollowers, lbCorsPreflight, lbJson, requireLbUser } from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

export const GET: RequestHandler = async ({ params, request, url }) => {
	const target = await requireLbUser(params.username, request, url);
	if (target instanceof Response) return target;

	const isLocked =
		Boolean(target.account?.requireFollowApproval) ||
		target.account?.defaultVisibility === 'followers';
	if (isLocked && !target.includeFollowers) {
		return lbJson(
			{ user: target.username, followers: [] },
			200,
			target.isAuthenticated
				? { 'Cache-Control': 'private, no-store', Vary: 'Authorization' }
				: { Vary: 'Authorization' }
		);
	}

	const data = await getLbFollowers(target.actor.id, target.username);
	return lbJson(
		data,
		200,
		target.isAuthenticated
			? { 'Cache-Control': 'private, no-store', Vary: 'Authorization' }
			: { Vary: 'Authorization' }
	);
};
