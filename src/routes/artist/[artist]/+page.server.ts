import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getArtistEntityInfo, parseEntityPeriod } from '#lib/server/entities';
import { getPublicOrigin } from '#lib/server/federation';

export const load: PageServerLoad = async ({ params, url, locals }) => {
	const period = parseEntityPeriod(url.searchParams.get('period'));
	const publicOrigin = getPublicOrigin(url.origin);
	const entity = await getArtistEntityInfo(params.artist, {
		period,
		recentLimit: 20,
		viewerActorId: locals.user?.actor.id ?? null,
		origin: publicOrigin
	});

	if (!entity) {
		error(404, 'Artist not found');
	}

	return {
		entity,
		period,
		publicOrigin
	};
};
