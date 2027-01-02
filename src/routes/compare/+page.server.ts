import { eq, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { scrobbles } from '#lib/server/db/schema';
import { discoverAndBackfillRemoteActorOutbox } from '#lib/server/federation';
import { resolvePublicActor } from '#lib/server/public-api';
import { isAcceptedFollower } from '#lib/server/social';
import { computeTasteCompatibility, type CompatibilityPeriod } from '#lib/server/taste';
import { getActorNeighbors } from '#lib/server/reports';

export const load: PageServerLoad = async ({ locals, url }) => {
	const handleA = (url.searchParams.get('a') || locals.user?.account.username || '').trim();
	const handleB = (url.searchParams.get('b') || '').trim();
	const period: CompatibilityPeriod = url.searchParams.get('period') === 'all' ? 'all' : '30d';

	let comparison = null;
	let errorMessage: string | null = null;

	if (handleA && handleB) {
		const [actorA, actorB] = await Promise.all([
			resolvePublicActor(handleA),
			resolvePublicActor(handleB)
		]);

		if (!actorA) {
			errorMessage = `Could not find listener "${handleA}"`;
		} else if (!actorB) {
			errorMessage = `Could not find listener "${handleB}"`;
		} else {
			if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
				for (const target of [actorA.actor, actorB.actor]) {
					if (!target.isLocal && target.uri.startsWith('http')) {
						const [countRow] = await db
							.select({ c: sql<number>`count(*)` })
							.from(scrobbles)
							.where(eq(scrobbles.actorId, target.id));
						if (Number(countRow?.c ?? 0) === 0) {
							void discoverAndBackfillRemoteActorOutbox(target.id, target.uri, 20);
						}
					}
				}
			}
			const viewerId = locals.user?.actor.id;
			const [canViewA, canViewB] = await Promise.all([
				isAcceptedFollower(viewerId, actorA.actor.id),
				isAcceptedFollower(viewerId, actorB.actor.id)
			]);
			comparison = await computeTasteCompatibility(actorA.actor.id, actorB.actor.id, {
				period,
				includeFollowersOnlyA: canViewA,
				includeFollowersOnlyB: canViewB
			});
		}
	}

	const viewer = locals.user
		? {
				actorId: locals.user.actor.id,
				username: locals.user.account.username,
				handle: locals.user.actor.handle,
				displayName: locals.user.actor.displayName || locals.user.account.username
			}
		: null;

	const neighborPeriod = period === 'all' ? 'all' : '30d';
	const neighbors = viewer
		? await getActorNeighbors(viewer.actorId, { period: neighborPeriod, limit: 8 })
		: null;

	return {
		handleA,
		handleB,
		period,
		comparison,
		errorMessage,
		viewer,
		neighbors
	};
};
