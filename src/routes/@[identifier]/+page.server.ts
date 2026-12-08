import type { PageServerLoad } from './$types';
import { _loadProfilePageData } from '../users/[identifier]/+page.server';

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadProfilePageData({ identifier: params.identifier, url, locals });
