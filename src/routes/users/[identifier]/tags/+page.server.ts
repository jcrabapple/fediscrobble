import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { resolveOptionalViewer, resolvePublicActor } from '#lib/server/public-api';
import { isAcceptedFollower } from '#lib/server/social';
import { getActorTagCloud, getActorTaggedEntities } from '#lib/server/tags';

export async function _loadUserTagsPageData({
	identifier,
	request,
	url,
	locals
}: {
	identifier: string;
	request: Request;
	url: URL;
	locals: App.Locals;
}) {
	const resolved = await resolvePublicActor(identifier);
	if (!resolved) {
		error(404, 'Listener not found.');
	}

	const viewer = await resolveOptionalViewer(request, url, locals);
	const isOwner = Boolean(viewer && viewer.actor.id === resolved.actor.id);
	const includeFollowersOnly =
		isOwner || (await isAcceptedFollower(viewer?.actor.id ?? null, resolved.actor.id));

	const cloud = await getActorTagCloud(resolved.actor.id, {
		limit: 200,
		includeFollowersOnly,
		includeAllVisibilitiesForOwner: isOwner
	});

	const selectedTag = (url.searchParams.get('tag') ?? '').trim();
	const taggedEntities = selectedTag
		? await getActorTaggedEntities(resolved.actor.id, selectedTag, includeFollowersOnly)
		: null;

	return {
		profile: {
			username: resolved.username,
			handle: resolved.actor.handle,
			displayName: resolved.actor.displayName || resolved.actor.handle,
			avatarUrl: resolved.actor.avatarUrl
		},
		isOwner,
		includeFollowersOnly,
		totalTags: cloud.totalTags,
		tags: cloud.tags,
		selectedTag: taggedEntities?.tag ?? null,
		taggedEntities: taggedEntities?.items ?? []
	};
}

export const load: PageServerLoad = ({ params, request, url, locals }) =>
	_loadUserTagsPageData({ identifier: params.identifier, request, url, locals });
