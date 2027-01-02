import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	CORS_HEADERS,
	buildPublicReadCacheHeaders,
	corsPreflight,
	resolveOptionalViewer,
	resolvePublicActor
} from '#lib/server/public-api';
import { isAcceptedFollower } from '#lib/server/social';
import { computeTasteCompatibility, type CompatibilityPeriod } from '#lib/server/taste';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ locals, request, url }) => {
	const handleA = url.searchParams.get('a')?.trim() || '';
	const handleB = url.searchParams.get('b')?.trim() || '';
	if (!handleA || !handleB) {
		return json(
			{ error: 'Query parameters "a" and "b" (listener handles) are required' },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const period: CompatibilityPeriod = url.searchParams.get('period') === 'all' ? 'all' : '30d';

	const [actorA, actorB] = await Promise.all([
		resolvePublicActor(handleA),
		resolvePublicActor(handleB)
	]);

	if (!actorA || !actorB) {
		return json(
			{ error: !actorA ? `Listener not found: ${handleA}` : `Listener not found: ${handleB}` },
			{ status: 404, headers: CORS_HEADERS }
		);
	}

	const viewer = await resolveOptionalViewer(request, url, locals);
	const viewerId = viewer?.actor.id;
	const [canViewA, canViewB] = await Promise.all([
		isAcceptedFollower(viewerId, actorA.actor.id),
		isAcceptedFollower(viewerId, actorB.actor.id)
	]);

	const comparison = await computeTasteCompatibility(actorA.actor.id, actorB.actor.id, {
		period,
		includeFollowersOnlyA: canViewA,
		includeFollowersOnlyB: canViewB
	});

	if (!comparison) {
		return json(
			{ error: 'Unable to compute compatibility' },
			{ status: 404, headers: CORS_HEADERS }
		);
	}

	const includesPrivateData = Boolean(viewerId && (canViewA || canViewB));

	return json(comparison, {
		headers: buildPublicReadCacheHeaders(includesPrivateData, 60)
	});
};
