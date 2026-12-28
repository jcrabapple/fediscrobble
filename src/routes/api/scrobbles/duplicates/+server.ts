import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { BULK_NO_STORE } from '#lib/server/scrobble-bulk-api';
import { normalizeWindowSeconds, scanDuplicateScrobbles } from '#lib/server/duplicates';

export const GET: RequestHandler = ({ locals, url }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: BULK_NO_STORE });
	}

	const rawWindow = url.searchParams.get('windowSeconds') ?? url.searchParams.get('window_seconds');
	const windowSeconds = normalizeWindowSeconds(rawWindow);
	const cursor = url.searchParams.get('cursor');
	const rawLimit = url.searchParams.get('limit');
	const parsedLimit = rawLimit ? Number(rawLimit) : undefined;
	const limit =
		parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
			? parsedLimit
			: undefined;

	const result = scanDuplicateScrobbles(locals.user.actor.id, {
		windowSeconds,
		cursor,
		limit
	});

	return json(result, { headers: BULK_NO_STORE });
};
