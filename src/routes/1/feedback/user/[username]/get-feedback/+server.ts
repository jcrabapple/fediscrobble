import type { RequestHandler } from './$types';
import {
	getLbUserFeedback,
	lbCorsPreflight,
	lbJson,
	parseLbPagination,
	requireLbUser
} from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

export const GET: RequestHandler = async ({ params, request, url }) => {
	const target = await requireLbUser(params.username, request, url);
	if (target instanceof Response) return target;

	const { count, offset } = parseLbPagination(url);
	const scoreRaw = url.searchParams.get('score');
	const metadataRaw = url.searchParams.get('metadata');

	const parsedScore = scoreRaw !== null ? Number.parseInt(scoreRaw, 10) : null;
	const score = parsedScore === 1 || parsedScore === -1 ? parsedScore : null;
	const includeMetadata = metadataRaw !== 'false' && metadataRaw !== '0';

	const data = await getLbUserFeedback({
		actorId: target.actor.id,
		username: target.username,
		visibilities: target.visibilities,
		count,
		offset,
		score,
		includeMetadata
	});

	return lbJson(data);
};
