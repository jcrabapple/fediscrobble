import type { Actions, PageServerLoad } from './$types';
import {
	_loadLikesPageData,
	_unlikeTrackAction
} from '../../users/[identifier]/likes/+page.server';

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadLikesPageData({ identifier: params.identifier, url, locals });

export const actions: Actions = {
	unlike: ({ params, request, locals }) =>
		_unlikeTrackAction({ identifier: params.identifier, request, locals })
};
