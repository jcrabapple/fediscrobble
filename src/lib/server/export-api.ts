import { PRIVATE_NO_STORE } from './mobile';
import {
	exportActivityStreamsArchive,
	exportCsvArchive,
	exportJsonlArchive,
	exportLastFmCsvArchive,
	exportListenBrainzArchive,
	exportPortableTakeoutArchive
} from './portability';

export interface ExportArchiveOptions {
	actorId: string;
	username: string;
	url: URL;
	includeActivityStreams: boolean;
}

export async function handleExportArchive({
	actorId,
	username,
	url,
	includeActivityStreams
}: ExportArchiveOptions): Promise<Response> {
	const formatParam = (url.searchParams.get('format') || 'listenbrainz').trim().toLowerCase();
	const format =
		(includeActivityStreams && formatParam === 'activitystreams') ||
		formatParam === 'csv' ||
		formatParam === 'jsonl' ||
		formatParam === 'lastfm-csv' ||
		formatParam === 'takeout' ||
		formatParam === 'listenbrainz'
			? formatParam
			: 'listenbrainz';
	const dateStamp = new Date().toISOString().slice(0, 10);

	if (format === 'activitystreams') {
		const archive = await exportActivityStreamsArchive(actorId, url.origin);
		return new Response(JSON.stringify(archive, null, 2), {
			status: 200,
			headers: {
				...PRIVATE_NO_STORE,
				'Content-Type': 'application/activity+json; charset=utf-8',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-activitystreams-${dateStamp}.jsonld"`
			}
		});
	}

	if (format === 'takeout') {
		const archive = await exportPortableTakeoutArchive(actorId, url.origin);
		return new Response(JSON.stringify(archive, null, 2), {
			status: 200,
			headers: {
				...PRIVATE_NO_STORE,
				'Content-Type': 'application/json; charset=utf-8',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-takeout-${dateStamp}.json"`
			}
		});
	}

	if (format === 'lastfm-csv') {
		const csv = await exportLastFmCsvArchive(actorId);
		return new Response(csv, {
			status: 200,
			headers: {
				...PRIVATE_NO_STORE,
				'Content-Type': 'text/csv; charset=utf-8',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-lastfm-${dateStamp}.csv"`
			}
		});
	}

	if (format === 'csv') {
		const csv = await exportCsvArchive(actorId);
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
		const jsonl = await exportJsonlArchive(actorId);
		return new Response(jsonl, {
			status: 200,
			headers: {
				...PRIVATE_NO_STORE,
				'Content-Type': 'application/x-ndjson; charset=utf-8',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-scrobbles-${dateStamp}.jsonl"`
			}
		});
	}

	const archive = await exportListenBrainzArchive(actorId);
	return new Response(JSON.stringify(archive, null, 2), {
		status: 200,
		headers: {
			...PRIVATE_NO_STORE,
			'Content-Type': 'application/json; charset=utf-8',
			'Content-Disposition': `attachment; filename="fediscrobble-${username}-listenbrainz-${dateStamp}.json"`
		}
	});
}
