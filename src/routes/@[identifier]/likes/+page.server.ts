import type { PageServerLoad } from './$types';
import { _loadLikesPageData } from '../../users/[identifier]/likes/+page.server';

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadLikesPageData({ identifier: params.identifier, url, locals });
