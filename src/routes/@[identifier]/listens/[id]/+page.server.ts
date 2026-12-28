import type { Actions, PageServerLoad } from './$types';
import {
	_deleteListenAction,
	_editListenAction,
	_loadListenPermalinkPage,
	_toggleListenLoveAction
} from '../../../users/[identifier]/listens/[id]/+page.server';

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadListenPermalinkPage({
		identifier: params.identifier,
		id: params.id,
		url,
		locals
	});

export const actions: Actions = {
	editScrobble: ({ params, request, locals }) =>
		_editListenAction({ identifier: params.identifier, id: params.id, request, locals }),
	deleteScrobble: ({ params, locals }) =>
		_deleteListenAction({
			identifier: params.identifier,
			id: params.id,
			locals,
			useShortPrefix: true
		}),
	toggleLove: ({ params, request, locals }) =>
		_toggleListenLoveAction({ identifier: params.identifier, id: params.id, request, locals })
};
