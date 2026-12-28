import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { handleExportArchive } from '#lib/server/export-api';

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}
	return handleExportArchive({
		actorId: locals.user.actor.id,
		username: locals.user.account.username,
		url,
		includeActivityStreams: true
	});
};
