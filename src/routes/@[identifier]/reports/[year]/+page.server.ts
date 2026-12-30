import type { PageServerLoad } from './$types';
import { _loadYearReportPageData } from '../../../users/[identifier]/reports/[year]/+page.server';

export const load: PageServerLoad = ({ params, request, url, locals }) =>
	_loadYearReportPageData({
		identifier: params.identifier,
		year: params.year,
		request,
		url,
		locals
	});
