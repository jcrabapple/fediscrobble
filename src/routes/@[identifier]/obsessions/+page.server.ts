import type { PageServerLoad } from './$types';
import { _loadObsessionsPageData } from '../../users/[identifier]/obsessions/+page.server';

export const load: PageServerLoad = ({ params, locals }) =>
	_loadObsessionsPageData({ identifier: params.identifier, locals });
