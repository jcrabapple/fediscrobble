import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	CORS_HEADERS,
	buildPublicReadCacheHeaders,
	corsPreflight,
	resolveOptionalViewer
} from '#lib/server/public-api';
import { getActorTagCloud } from '#lib/server/tags';
import { isAcceptedFollower } from '#lib/server/social';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, request, url, locals }) => {
	const handle = decodeURIComponent(params.handle ?? '').trim();
	if (!handle) {
		return json({ error: 'Actor handle is required.' }, { status: 400, headers: CORS_HEADERS });
	}

	const viewer = await resolveOptionalViewer(request, url, locals);
	const resolved = await resolveActorForTags(handle);
	if (!resolved) {
		return json({ error: 'Actor not found.' }, { status: 404, headers: CORS_HEADERS });
	}

	const isOwner = Boolean(viewer && viewer.actor.id === resolved.actorId);
	const includeFollowersOnly =
		isOwner || (await isAcceptedFollower(viewer?.actor.id ?? null, resolved.actorId));

	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '50', 10);
	const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 50;

	const cloud = await getActorTagCloud(resolved.actorId, {
		limit,
		includeFollowersOnly
	});

	return json(
		{
			actor: {
				handle: resolved.handle,
				username: resolved.username,
				display_name: resolved.displayName || resolved.handle
			},
			total_tags: cloud.totalTags,
			tags: cloud.tags.map((t) => ({
				tag: t.tag,
				normalized_tag: t.normalized_tag,
				count: t.count,
				weight: t.weight
			}))
		},
		{ headers: buildPublicReadCacheHeaders(Boolean(viewer), 60) }
	);
};

async function resolveActorForTags(rawHandle: string): Promise<{
	actorId: string;
	handle: string;
	username: string | null;
	displayName: string;
} | null> {
	const { resolvePublicActor } = await import('#lib/server/public-api');
	const resolved = await resolvePublicActor(rawHandle);
	if (!resolved) return null;
	return {
		actorId: resolved.actor.id,
		handle: resolved.actor.handle,
		username: resolved.username,
		displayName: resolved.actor.displayName
	};
}
