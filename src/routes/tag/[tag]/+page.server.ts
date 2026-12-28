import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getTagDetail, parseTagEntityType } from '#lib/server/tags';

export const load: PageServerLoad = async ({ params, url }) => {
	const rawType = (url.searchParams.get('entity_type') ?? 'all').trim();
	const entityType = rawType === 'all' ? 'all' : parseTagEntityType(rawType);
	if (!entityType) {
		error(400, 'Invalid entity_type. Expected all, artist, album, or track.');
	}

	const rawPage = Number.parseInt(url.searchParams.get('page') ?? '1', 10);
	const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
	const pageSize = 25;

	const detail = await getTagDetail(params.tag, {
		entityType,
		limit: pageSize,
		offset: (page - 1) * pageSize
	});
	if (!detail.normalized_tag || detail.total_count === 0) {
		error(404, 'Tag not found.');
	}

	const totalPages = Math.max(1, Math.ceil(detail.total_count / pageSize));

	return {
		tag: detail.tag,
		normalizedTag: detail.normalized_tag,
		totalCount: detail.total_count,
		entityType,
		page,
		totalPages,
		items: detail.items
	};
};
