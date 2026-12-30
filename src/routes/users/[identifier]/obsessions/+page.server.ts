import { error } from '@sveltejs/kit';
import { eq, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { attachObsessionCovers, getActorObsessions } from '#lib/server/reports';
import { isAcceptedFollower } from '#lib/server/social';

export async function _loadObsessionsPageData({
	identifier,
	locals
}: {
	identifier: string;
	locals: App.Locals;
}) {
	const lowerId = identifier.trim().toLowerCase();
	const [row] = await db
		.select({
			actorId: actors.id,
			username: localAccounts.username,
			handle: actors.handle,
			displayName: actors.displayName,
			summary: actors.summary,
			avatarUrl: actors.avatarUrl
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(sql`lower(${localAccounts.username}) = ${lowerId}`)
		.limit(1);

	if (!row) {
		error(404, 'Listener not found');
	}

	const isOwner = locals.user?.actor.id === row.actorId;
	const canViewFollowersOnly =
		isOwner || (await isAcceptedFollower(locals.user?.actor.id, row.actorId));

	const raw = getActorObsessions(row.actorId, {
		includeHistory: true,
		includeFollowersOnly: canViewFollowersOnly,
		limit: 50
	});

	const combined = raw.active ? [raw.active, ...raw.history] : raw.history;
	const enriched = await attachObsessionCovers(row.actorId, combined, {
		includeFollowersOnly: canViewFollowersOnly
	});

	return {
		profile: row,
		isOwner,
		active: raw.active ? (enriched[0] ?? null) : null,
		history: raw.active ? enriched.slice(1) : enriched
	};
}

export const load: PageServerLoad = async ({ params, locals }) =>
	_loadObsessionsPageData({ identifier: params.identifier, locals });
