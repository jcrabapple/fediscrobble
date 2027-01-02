import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getArtistEntityInfo, parseEntityPeriod, parseEntityScope } from '#lib/server/entities';
import { getPublicOrigin } from '#lib/server/federation';

export const load: PageServerLoad = async ({ params, url, locals }) => {
	const period = parseEntityPeriod(url.searchParams.get('period'));
	const viewerActorId = locals.user?.actor.id ?? null;
	const scope = parseEntityScope(url.searchParams.get('scope'), viewerActorId);
	const publicOrigin = getPublicOrigin(url.origin);
	const entity = await getArtistEntityInfo(params.artist, {
		period,
		scope,
		recentLimit: 20,
		viewerActorId,
		origin: publicOrigin
	});

	if (!entity) {
		error(404, 'Artist not found');
	}

	return {
		entity,
		period,
		scope,
		publicOrigin
	};
};
