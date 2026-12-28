import type { RequestHandler } from './$types';
import {
	getLbSitewideStats,
	lbCorsPreflight,
	lbError,
	lbJson,
	normalizeLbRange,
	parseLbPagination
} from '#lib/server/listenbrainz';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () => lbCorsPreflight();

export const GET: RequestHandler = async ({ params, url }) => {
	const metric = params.metric;
	if (metric !== 'artists' && metric !== 'releases' && metric !== 'recordings') {
		return lbError(404, `Unsupported sitewide stats endpoint: ${metric}`);
	}

	const range = normalizeLbRange(url.searchParams.get('range'));
	const { count, offset } = parseLbPagination(url);

	const data = await getLbSitewideStats({ type: metric, range, count, offset });
	return lbJson(data);
};
