import { redirect } from '@sveltejs/kit';
import { eq, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { scrobbles } from '#lib/server/db/schema';

export const load: PageServerLoad = ({ locals, url }) => {
	if (!locals.user) {
		redirect(302, '/');
	}

	const { actor, account } = locals.user;
	const countRow = db
		.select({ total: sql<number>`count(*)` })
		.from(scrobbles)
		.where(eq(scrobbles.actorId, actor.id))
		.get();

	const fromParam = url.searchParams.get('from');
	const from = fromParam === 'profile' ? 'profile' : 'settings';

	return {
		username: account.username,
		totalScrobbles: Number(countRow?.total ?? 0),
		from
	};
};
