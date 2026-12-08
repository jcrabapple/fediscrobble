import type { LayoutServerLoad } from './$types';
import { getPublicOrigin } from '#lib/server/federation';

export const load: LayoutServerLoad = ({ locals, url }) => {
	return {
		viewer: locals.user
			? {
					username: locals.user.account.username,
					handle: locals.user.actor.handle,
					displayName: locals.user.actor.displayName,
					avatarUrl: locals.user.actor.avatarUrl
				}
			: null,
		publicOrigin: getPublicOrigin(url.origin)
	};
};
