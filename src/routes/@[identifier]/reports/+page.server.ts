import type { PageServerLoad } from './$types';
import { _loadReportsPageData } from '../../users/[identifier]/reports/+page.server';

export const load: PageServerLoad = ({ params, request, url, locals }) =>
	_loadReportsPageData({ identifier: params.identifier, request, url, locals });
