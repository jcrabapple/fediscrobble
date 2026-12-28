import type { PageServerLoad } from './$types';
import { getGlobalTagCloud } from '#lib/server/tags';

export const load: PageServerLoad = async ({ url }) => {
	const q = (url.searchParams.get('q') ?? '').trim();
	const cloud = await getGlobalTagCloud({ limit: 200, query: q || null });
	return {
		q,
		totalTags: cloud.totalTags,
		tags: cloud.tags
	};
};
