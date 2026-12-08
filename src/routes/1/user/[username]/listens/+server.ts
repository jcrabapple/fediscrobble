import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getLbUserListens,
	LB_CORS_HEADERS,
	lbCorsPreflight,
	resolveLbTargetAndVisibilities
} from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

function parseOptionalEpoch(raw: string | null): number | null {
	if (!raw) return null;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export const GET: RequestHandler = async ({ params, request, url }) => {
	const target = await resolveLbTargetAndVisibilities(params.username, request, url);
	if (!target) {
		return json(
			{ code: 404, error: `Cannot find user: ${params.username}` },
			{ status: 404, headers: LB_CORS_HEADERS }
		);
	}

	const countRaw = Number.parseInt(url.searchParams.get('count') ?? '25', 10);
	const count = Number.isFinite(countRaw) && countRaw > 0 ? countRaw : 25;
	const maxTs = parseOptionalEpoch(url.searchParams.get('max_ts'));
	const minTs = parseOptionalEpoch(url.searchParams.get('min_ts'));

	const data = await getLbUserListens({
		actorId: target.actor.id,
		visibilities: target.visibilities,
		count,
		maxTs,
		minTs
	});

	return json(data, { headers: LB_CORS_HEADERS });
};
