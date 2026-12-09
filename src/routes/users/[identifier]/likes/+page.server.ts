import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { getActorLikes } from '#lib/server/listenbrainz';

const PAGE_SIZE = 25;

export const load: PageServerLoad = async ({ params, url }) => {
	const [row] = await db
		.select({
			actorId: actors.id,
			username: localAccounts.username,
			handle: actors.handle,
			displayName: actors.displayName,
			avatarUrl: actors.avatarUrl
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(localAccounts.username, params.identifier))
		.limit(1);

	if (!row) {
		error(404, 'Listener not found');
	}

	const rawPage = Number.parseInt(url.searchParams.get('page') ?? '1', 10);
	const requestedPage = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

	const firstPass = await getActorLikes(row.actorId, {
		limit: PAGE_SIZE,
		offset: (requestedPage - 1) * PAGE_SIZE
	});
	const totalPages = Math.max(1, Math.ceil(firstPass.totalCount / PAGE_SIZE));
	const page = Math.min(requestedPage, totalPages);

	const likes =
		page === requestedPage
			? firstPass
			: await getActorLikes(row.actorId, {
					limit: PAGE_SIZE,
					offset: (page - 1) * PAGE_SIZE
				});

	return {
		profile: row,
		items: likes.items,
		totalCount: likes.totalCount,
		page,
		totalPages,
		pageSize: PAGE_SIZE
	};
};
