import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { searchAll, type SearchScope, type SearchType } from '#lib/server/entities';
import {
	CORS_HEADERS,
	buildPublicReadCacheHeaders,
	corsPreflight,
	resolveOptionalViewer
} from '#lib/server/public-api';

const VALID_TYPES = new Set<SearchType>(['all', 'actors', 'artists', 'albums', 'tracks', 'tags']);

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ url, request, locals }) => {
	const rawQ = (url.searchParams.get('q') ?? '').trim();
	if (!rawQ) {
		return json(
			{ error: 'Query parameter "q" is required.' },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const rawType = (url.searchParams.get('type') ?? 'all').trim() as SearchType;
	if (!VALID_TYPES.has(rawType)) {
		return json(
			{
				error: 'Invalid "type" parameter. Expected all, actors, artists, albums, tracks, or tags.'
			},
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const rawScope = (url.searchParams.get('scope') ?? 'global').trim();
	if (rawScope !== 'global' && rawScope !== 'me') {
		return json(
			{ error: 'Invalid "scope" parameter. Expected global or me.' },
			{ status: 400, headers: CORS_HEADERS }
		);
	}
	const scope: SearchScope = rawScope;

	const viewer = await resolveOptionalViewer(request, url, locals);
	if (scope === 'me' && !viewer) {
		return json(
			{ error: 'Authentication required for personal library search.' },
			{
				status: 401,
				headers: {
					...CORS_HEADERS,
					'Cache-Control': 'private, no-store'
				}
			}
		);
	}

	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '8', 10);
	const limit = Number.isFinite(rawLimit) ? rawLimit : 8;

	const results = await searchAll({
		query: rawQ,
		type: rawType,
		scope,
		limit,
		viewerActorId: viewer?.actor.id ?? null
	});

	return json(results, {
		headers: buildPublicReadCacheHeaders(Boolean(viewer) || scope === 'me', 60)
	});
};
