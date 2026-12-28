import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	exportActivityStreamsArchive,
	exportCsvArchive,
	exportJsonlArchive,
	exportListenBrainzArchive
} from '#lib/server/portability';

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const formatParam = (url.searchParams.get('format') || 'listenbrainz').trim().toLowerCase();
	const format =
		formatParam === 'activitystreams' ||
		formatParam === 'csv' ||
		formatParam === 'jsonl' ||
		formatParam === 'listenbrainz'
			? formatParam
			: 'listenbrainz';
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

	if (format === 'csv') {
		const csv = await exportCsvArchive(locals.user.actor.id);
		return new Response(csv, {
			status: 200,
			headers: {
				'Content-Type': 'text/csv; charset=utf-8',
				'Cache-Control': 'private, no-store',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-scrobbles-${dateStamp}.csv"`
			}
		});
	}

	if (format === 'jsonl') {
		const jsonl = await exportJsonlArchive(locals.user.actor.id);
		return new Response(jsonl, {
			status: 200,
			headers: {
				'Content-Type': 'application/x-ndjson; charset=utf-8',
				'Cache-Control': 'private, no-store',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-scrobbles-${dateStamp}.jsonl"`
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
