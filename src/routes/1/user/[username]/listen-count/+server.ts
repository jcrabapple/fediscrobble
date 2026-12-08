import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getLbListenCount,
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

	const data = await getLbListenCount({
		actorId: target.actor.id,
		visibilities: target.visibilities
	});

	return json(data, { headers: LB_CORS_HEADERS });
};
