import type { Actions, PageServerLoad } from './$types';
import {
	_deleteScrobbleAction,
	_editScrobbleAction,
	_loadProfilePageData,
	_toggleLoveAction
} from '../users/[identifier]/+page.server';

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadProfilePageData({ identifier: params.identifier, url, locals });

export const actions: Actions = {
	deleteScrobble: ({ params, request, locals }) =>
		_deleteScrobbleAction({ identifier: params.identifier, request, locals }),
	editScrobble: ({ params, request, locals }) =>
		_editScrobbleAction({ identifier: params.identifier, request, locals }),
	toggleLove: ({ params, request, locals }) =>
		_toggleLoveAction({ identifier: params.identifier, request, locals })
};
