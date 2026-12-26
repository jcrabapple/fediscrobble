import type { RequestHandler } from './$types';
import {
	getLbUserListens,
	lbCorsPreflight,
	lbJson,
	parseLbPagination,
	requireLbUser
} from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

function parseOptionalEpoch(raw: string | null): number | null {
	if (!raw) return null;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export const GET: RequestHandler = async ({ params, request, url }) => {
	const target = await requireLbUser(params.username, request, url);
	if (target instanceof Response) return target;

	const { count } = parseLbPagination(url);
	const maxTs = parseOptionalEpoch(url.searchParams.get('max_ts'));
	const minTs = parseOptionalEpoch(url.searchParams.get('min_ts'));

	const data = await getLbUserListens({
		actorId: target.actor.id,
		visibilities: target.visibilities,
		count,
		maxTs,
		minTs
	});

	return lbJson(data);
};
