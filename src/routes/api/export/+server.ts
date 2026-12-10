import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { exportActivityStreamsArchive, exportListenBrainzArchive } from '#lib/server/portability';

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const format =
		url.searchParams.get('format') === 'activitystreams' ? 'activitystreams' : 'listenbrainz';
	const username = locals.user.account.username;
	const dateStamp = new Date().toISOString().slice(0, 10);

	if (format === 'activitystreams') {
		const archive = await exportActivityStreamsArchive(locals.user.actor.id, url.origin);
		return new Response(JSON.stringify(archive, null, 2), {
			status: 200,
			headers: {
				'Content-Type': 'application/activity+json; charset=utf-8',
				'Cache-Control': 'private, no-store',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-activitystreams-${dateStamp}.jsonld"`
			}
		});
	}

	const archive = await exportListenBrainzArchive(locals.user.actor.id);
	return new Response(JSON.stringify(archive, null, 2), {
		status: 200,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'private, no-store',
			'Content-Disposition': `attachment; filename="fediscrobble-${username}-listenbrainz-${dateStamp}.json"`
		}
	});
};
