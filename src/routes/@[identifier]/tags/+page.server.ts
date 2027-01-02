import type { PageServerLoad } from './$types';
import { _loadUserTagsPageData } from '../../users/[identifier]/tags/+page.server';

export const load: PageServerLoad = ({ params, request, url, locals }) =>
	_loadUserTagsPageData({ identifier: params.identifier, request, url, locals });
