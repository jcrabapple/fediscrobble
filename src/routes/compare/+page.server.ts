import type { PageServerLoad } from './$types';
import { resolvePublicActor } from '#lib/server/public-api';
import { isAcceptedFollower } from '#lib/server/social';
import { computeTasteCompatibility, type CompatibilityPeriod } from '#lib/server/taste';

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

	return {
		handleA,
		handleB,
		period,
		comparison,
		errorMessage
	};
};
