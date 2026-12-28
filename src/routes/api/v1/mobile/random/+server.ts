import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import { parseRandomPickType, pickRandomEntity } from '#lib/server/reports';
import { parseStatsPeriod } from '#lib/stats-period';

export const GET: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}

	const type = parseRandomPickType(url.searchParams.get('type'));
	const period = parseStatsPeriod(url.searchParams.get('period') ?? 'all');
	const tag = url.searchParams.get('tag');

	const pick = await pickRandomEntity(auth.actor.id, { type, period, tag });
	if (!pick) {
		return json(
			{ error: 'No matching plays found for a random pick.' },
			{ status: 404, headers: PRIVATE_NO_STORE }
		);
	}

	return json(pick, { headers: PRIVATE_NO_STORE });
};
