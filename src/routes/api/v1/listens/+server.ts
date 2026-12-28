import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getGlobalListensPage } from '#lib/server/entities';
import { getPublicOrigin } from '#lib/server/federation';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';

function parseOptionalCursor(raw: string | null): number | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const n = Number.parseInt(trimmed, 10);
	return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ url }) => {
	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '25', 10);
	const limit = Number.isFinite(rawLimit) ? rawLimit : 25;
	const maxTs = parseOptionalCursor(url.searchParams.get('max_ts'));
	const minTs = parseOptionalCursor(url.searchParams.get('min_ts'));
	const actor = url.searchParams.get('actor')?.trim() || null;
	const q = url.searchParams.get('q')?.trim() || null;

	const page = await getGlobalListensPage({
		limit,
		maxTs,
		minTs,
		actor,
		q,
		origin: getPublicOrigin(url.origin)
	});

	return json(page, {
		headers: {
			...CORS_HEADERS,
			'Cache-Control': 'public, max-age=15'
		}
	});
};
