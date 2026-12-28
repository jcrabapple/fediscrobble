import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import {
	exportCsvArchive,
	exportJsonlArchive,
	exportListenBrainzArchive
} from '#lib/server/portability';

export const GET: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}

	const formatParam = (url.searchParams.get('format') || 'listenbrainz').trim().toLowerCase();
	const format =
		formatParam === 'csv' || formatParam === 'jsonl' || formatParam === 'listenbrainz'
			? formatParam
			: 'listenbrainz';
	const username = auth.account.username;
	const dateStamp = new Date().toISOString().slice(0, 10);

	if (format === 'csv') {
		const csv = await exportCsvArchive(auth.actor.id);
		return new Response(csv, {
			status: 200,
			headers: {
				...PRIVATE_NO_STORE,
				'Content-Type': 'text/csv; charset=utf-8',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-scrobbles-${dateStamp}.csv"`
			}
		});
	}

	if (format === 'jsonl') {
		const jsonl = await exportJsonlArchive(auth.actor.id);
		return new Response(jsonl, {
			status: 200,
			headers: {
				...PRIVATE_NO_STORE,
				'Content-Type': 'application/x-ndjson; charset=utf-8',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-scrobbles-${dateStamp}.jsonl"`
			}
		});
	}

	const archive = await exportListenBrainzArchive(auth.actor.id);
	return new Response(JSON.stringify(archive, null, 2), {
		status: 200,
		headers: {
			...PRIVATE_NO_STORE,
			'Content-Type': 'application/json; charset=utf-8',
			'Content-Disposition': `attachment; filename="fediscrobble-${username}-listenbrainz-${dateStamp}.json"`
		}
	});
};
