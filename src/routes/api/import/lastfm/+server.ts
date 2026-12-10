import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	fetchLastFmApiHistory,
	importLastFmEntries,
	parseLastFmCsv
} from '#lib/server/portability';
import type { ScrobbleVisibility } from '#lib/server/scrobble';

const MAX_CSV_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_CSV_ROWS = 10_000;

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const defaultVisibility = (locals.user.account.defaultVisibility ||
		'public') as ScrobbleVisibility;
	const contentType = request.headers.get('content-type') || '';

	if (contentType.includes('multipart/form-data')) {
		const formData = await request.formData();
		const file = formData.get('file');
		if (!(file instanceof File)) {
			error(400, 'CSV file field "file" is required');
		}
		if (file.size > MAX_CSV_BYTES) {
			error(413, 'CSV file exceeds 10 MB limit');
		}
		const csvText = await file.text();
		const entries = parseLastFmCsv(csvText);
		if (entries.length === 0) {
			error(400, 'No valid Last.fm scrobble rows found in CSV');
		}
		if (entries.length > MAX_CSV_ROWS) {
			error(
				413,
				`CSV contains ${entries.length} rows; please split into batches of at most ${MAX_CSV_ROWS} rows`
			);
		}
		const visRaw = formData.get('visibility');
		const visibility: ScrobbleVisibility =
			visRaw === 'public' || visRaw === 'unlisted' || visRaw === 'followers'
				? visRaw
				: defaultVisibility;

		const result = await importLastFmEntries(locals.user.actor.id, entries, visibility);
		return json({ status: 'ok', mode: 'csv', ...result });
	}

	const body = (await request.json().catch(() => null)) as {
		mode?: 'csv' | 'api';
		csv?: string;
		username?: string;
		apiKey?: string;
		maxPages?: number;
		visibility?: ScrobbleVisibility;
	} | null;

	if (!body) {
		error(400, 'Invalid JSON body');
	}

	const visibility: ScrobbleVisibility =
		body.visibility === 'public' ||
		body.visibility === 'unlisted' ||
		body.visibility === 'followers'
			? body.visibility
			: defaultVisibility;

	if (body.mode === 'api') {
		const apiKey = body.apiKey?.trim() || process.env.LASTFM_API_KEY?.trim() || '';
		if (!body.username?.trim()) {
			error(400, 'Last.fm username is required');
		}
		if (!apiKey) {
			error(400, 'Last.fm API key is required (or set LASTFM_API_KEY on the server)');
		}
		try {
			const entries = await fetchLastFmApiHistory({
				username: body.username,
				apiKey,
				maxPages: body.maxPages
			});
			const result = await importLastFmEntries(locals.user.actor.id, entries, visibility);
			return json({ status: 'ok', mode: 'api', ...result });
		} catch (err) {
			error(400, err instanceof Error ? err.message : 'Last.fm API import failed');
		}
	}

	if (!body.csv || typeof body.csv !== 'string') {
		error(400, 'Provide either csv content or mode="api" with username');
	}
	if (Buffer.byteLength(body.csv, 'utf8') > MAX_CSV_BYTES) {
		error(413, 'CSV payload exceeds 10 MB limit');
	}

	const entries = parseLastFmCsv(body.csv);
	if (entries.length === 0) {
		error(400, 'No valid Last.fm scrobble rows found in CSV');
	}
	if (entries.length > MAX_CSV_ROWS) {
		error(
			413,
			`CSV contains ${entries.length} rows; please split into batches of at most ${MAX_CSV_ROWS} rows`
		);
	}

	const result = await importLastFmEntries(locals.user.actor.id, entries, visibility);
	return json({ status: 'ok', mode: 'csv', ...result });
};
