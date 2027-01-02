import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { importNormalizedBatch } from '#lib/server/portability';
import type { ScrobbleVisibility } from '#lib/server/scrobble';

const MAX_BATCH_BYTES = 1024 * 1024; // 1 MB
const MAX_BATCH_ITEMS = 1000;

const ALLOWED_SOURCES = new Set([
	'lastfm-csv',
	'listenbrainz',
	'spotify',
	'panoscrobbler',
	'maloja',
	'fediscrobble-portable',
	'archive-import'
]);

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const declaredLength = Number.parseInt(request.headers.get('content-length') || '', 10);
	if (Number.isFinite(declaredLength) && declaredLength > MAX_BATCH_BYTES) {
		error(413, 'Batch payload exceeds 1 MB limit');
	}

	const rawText = await request.text();
	if (Buffer.byteLength(rawText, 'utf8') > MAX_BATCH_BYTES) {
		error(413, 'Batch payload exceeds 1 MB limit');
	}

	let body: {
		listens?: unknown;
		source?: unknown;
		visibility?: unknown;
	} | null = null;

	try {
		const parsed = JSON.parse(rawText) as unknown;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			body = parsed;
		}
	} catch {
		body = null;
	}

	if (!body || !Array.isArray(body.listens)) {
		error(400, 'JSON body must include a "listens" array');
	}

	if (body.listens.length === 0) {
		error(400, 'Batch "listens" array must contain at least 1 play');
	}

	if (body.listens.length > MAX_BATCH_ITEMS) {
		error(
			413,
			`Batch contains ${body.listens.length} plays; maximum is ${MAX_BATCH_ITEMS} per request`
		);
	}

	const defaultVisibility = (locals.user.account.defaultVisibility ||
		'public') as ScrobbleVisibility;
	const visibility: ScrobbleVisibility =
		body.visibility === 'public' ||
		body.visibility === 'unlisted' ||
		body.visibility === 'followers'
			? body.visibility
			: defaultVisibility;

	const rawSource = typeof body.source === 'string' ? body.source.trim().toLowerCase() : '';
	const source = ALLOWED_SOURCES.has(rawSource) ? `import:${rawSource}` : 'import:archive';

	const result = await importNormalizedBatch(locals.user.actor.id, body.listens, {
		source,
		visibility
	});

	return json({
		status: 'ok',
		...result
	});
};
