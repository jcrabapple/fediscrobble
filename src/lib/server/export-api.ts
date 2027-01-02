import { PRIVATE_NO_STORE } from './mobile';
import {
	exportActivityStreamsArchive,
	exportListenBrainzArchive,
	exportPortableTakeoutArchive,
	streamCsvArchive,
	streamJsonlArchive,
	streamLastFmCsvArchive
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
		return new Response(streamLastFmCsvArchive(actorId), {
			status: 200,
			headers: {
				...PRIVATE_NO_STORE,
				'Content-Type': 'text/csv; charset=utf-8',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-lastfm-${dateStamp}.csv"`
			}
		});
	}

	if (format === 'csv') {
		return new Response(streamCsvArchive(actorId), {
			status: 200,
			headers: {
				...PRIVATE_NO_STORE,
				'Content-Type': 'text/csv; charset=utf-8',
				'Content-Disposition': `attachment; filename="fediscrobble-${username}-scrobbles-${dateStamp}.csv"`
			}
		});
	}

	if (format === 'jsonl') {
		return new Response(streamJsonlArchive(actorId), {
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
