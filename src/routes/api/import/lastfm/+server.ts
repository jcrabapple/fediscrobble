import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	fetchLastFmApiHistory,
	fetchLastFmApiPage,
	importLastFmEntries,
	LastFmRateLimitError,
	parseLastFmCsv
} from '#lib/server/portability';
import type { ScrobbleVisibility } from '#lib/server/scrobble';

/**
 * Legacy Last.fm import endpoint (CSV + multi-page API) and paginated Last.fm API proxy.
 * For large CSV or multi-format archive imports (>10,000 rows or >10 MB), use POST /api/import/batch
 * with client-parsed batches of up to 1,000 plays (<1 MB per request).
 */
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
			error(413, 'CSV file exceeds 10 MB limit; use POST /api/import/batch for large archives');
		}
		const csvText = await file.text();
		const entries = parseLastFmCsv(csvText);
		if (entries.length === 0) {
			error(400, 'No valid Last.fm scrobble rows found in CSV');
		}
		if (entries.length > MAX_CSV_ROWS) {
			error(
				413,
				`CSV contains ${entries.length} rows; use POST /api/import/batch or split into batches of at most ${MAX_CSV_ROWS} rows`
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
		page?: number;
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

		// Paginated cursor mode: fetch and commit a single page (up to 200 plays) and return pagination metadata
		if (typeof body.page === 'number') {
			if (!Number.isInteger(body.page) || body.page < 1) {
				error(400, 'page must be a positive integer');
			}
			try {
				const pageData = await fetchLastFmApiPage({
					username: body.username,
					apiKey,
					page: body.page
				});
				const result = await importLastFmEntries(
					locals.user.actor.id,
					pageData.entries,
					visibility,
					{ singleTransaction: true }
				);
				return json({
					status: 'ok',
					mode: 'api',
					page: pageData.page,
					totalPages: pageData.totalPages,
					totalTracks: pageData.totalTracks,
					hasMore: pageData.hasMore,
					parsed: result.parsed,
					imported: result.imported,
					duplicates: result.duplicates,
					invalid: pageData.invalid
				});
			} catch (err) {
				if (err instanceof LastFmRateLimitError) {
					return json(
						{
							message: err.message,
							retryAfter: err.retryAfterSeconds
						},
						{
							status: 429,
							headers: { 'Retry-After': String(err.retryAfterSeconds) }
						}
					);
				}
				error(400, err instanceof Error ? err.message : 'Last.fm API import failed');
			}
		}

		// Legacy mode (no page cursor)
		try {
			const entries = await fetchLastFmApiHistory({
				username: body.username,
				apiKey,
				maxPages: body.maxPages
			});
			const result = await importLastFmEntries(locals.user.actor.id, entries, visibility);
			return json({ status: 'ok', mode: 'api', ...result });
		} catch (err) {
			if (err instanceof LastFmRateLimitError) {
				return json(
					{
						message: err.message,
						retryAfter: err.retryAfterSeconds
					},
					{
						status: 429,
						headers: { 'Retry-After': String(err.retryAfterSeconds) }
					}
				);
			}
			error(400, err instanceof Error ? err.message : 'Last.fm API import failed');
		}
	}

	if (!body.csv || typeof body.csv !== 'string') {
		error(400, 'Provide either csv content or mode="api" with username');
	}
	if (Buffer.byteLength(body.csv, 'utf8') > MAX_CSV_BYTES) {
		error(413, 'CSV payload exceeds 10 MB limit; use POST /api/import/batch for large archives');
	}

	const entries = parseLastFmCsv(body.csv);
	if (entries.length === 0) {
		error(400, 'No valid Last.fm scrobble rows found in CSV');
	}
	if (entries.length > MAX_CSV_ROWS) {
		error(
			413,
			`CSV contains ${entries.length} rows; use POST /api/import/batch or split into batches of at most ${MAX_CSV_ROWS} rows`
		);
	}

	const result = await importLastFmEntries(locals.user.actor.id, entries, visibility);
	return json({ status: 'ok', mode: 'csv', ...result });
};
