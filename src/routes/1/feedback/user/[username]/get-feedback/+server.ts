import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getLbUserFeedback,
	LB_CORS_HEADERS,
	lbCorsPreflight,
	resolveLbTargetAndVisibilities
} from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

export const GET: RequestHandler = async ({ params, request, url }) => {
	const target = await resolveLbTargetAndVisibilities(params.username, request, url);
	if (!target) {
		return json(
			{ code: 404, error: `Cannot find user: ${params.username}` },
			{ status: 404, headers: LB_CORS_HEADERS }
		);
	}

	const countRaw = Number.parseInt(url.searchParams.get('count') ?? '25', 10);
	const offsetRaw = Number.parseInt(url.searchParams.get('offset') ?? '0', 10);
	const scoreRaw = url.searchParams.get('score');
	const metadataRaw = url.searchParams.get('metadata');

	const count = Number.isFinite(countRaw) && countRaw > 0 ? countRaw : 25;
	const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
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

	return json(data, { headers: LB_CORS_HEADERS });
};
