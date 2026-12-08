import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';

export const load: PageServerLoad = async ({ params }) => {
	const [row] = await db
		.select({
			username: localAccounts.username,
			instanceDomain: localAccounts.instanceDomain,
			mastodonActorUri: localAccounts.mastodonActorUri,
			handle: actors.handle,
			displayName: actors.displayName,
			summary: actors.summary,
			avatarUrl: actors.avatarUrl,
			uri: actors.uri
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(localAccounts.username, params.identifier))
		.limit(1);

	if (!row) {
		throw error(404, 'Listener not found');
	}

	return { profile: row };
};
