import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	TagValidationError,
	addActorEntityTags,
	getActorEntityTags,
	getActorTagCloud,
	parseTagEntityType,
	parseTagVisibility,
	removeActorEntityTag,
	type TagEntityType
} from '#lib/server/tags';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

function errorResponse(message: string, status: number): Response {
	return json({ error: message }, { status, headers: NO_STORE });
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
	const raw: unknown = await request.json().catch(() => null);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	return raw as Record<string, unknown>;
}

function parseEntityFromQuery(url: URL): {
	entityType: TagEntityType;
	artist: string;
	album?: string | null;
	track?: string | null;
} | null {
	const entityType = parseTagEntityType(url.searchParams.get('entity_type'));
	if (!entityType) return null;
	const artist = (url.searchParams.get('artist') ?? '').trim();
	if (!artist) return null;
	return {
		entityType,
		artist,
		album: url.searchParams.get('album'),
		track: url.searchParams.get('track')
	};
}

function parseEntityFromBody(body: Record<string, unknown>): {
	entityType: TagEntityType;
	artist: string;
	album?: string | null;
	track?: string | null;
} | null {
	const entityType = parseTagEntityType(
		typeof body.entity_type === 'string' ? body.entity_type : null
	);
	if (!entityType) return null;
	const artist = typeof body.artist === 'string' ? body.artist.trim() : '';
	if (!artist) return null;
	return {
		entityType,
		artist,
		album: typeof body.album === 'string' ? body.album : null,
		track: typeof body.track === 'string' ? body.track : null
	};
}

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) return errorResponse('Authentication required.', 401);

	const entity = parseEntityFromQuery(url);
	if (entity) {
		try {
			const result = getActorEntityTags({
				actorId: locals.user.actor.id,
				entityType: entity.entityType,
				artist: entity.artist,
				album: entity.album,
				track: entity.track
			});
			return json({ tags: result.tags, visibility: result.visibility }, { headers: NO_STORE });
		} catch (err) {
			if (err instanceof TagValidationError) {
				return errorResponse(err.message, err.status);
			}
			throw err;
		}
	}

	const rawLimit = Number.parseInt(url.searchParams.get('limit') || '50', 10);
	const cloud = await getActorTagCloud(locals.user.actor.id, {
		limit: Number.isFinite(rawLimit) ? rawLimit : 50,
		includeAllVisibilitiesForOwner: true
	});
	return json({ total_tags: cloud.totalTags, tags: cloud.tags }, { headers: NO_STORE });
};

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) return errorResponse('Authentication required.', 401);

	const body = await readJsonBody(request);
	if (!body) return errorResponse('Invalid JSON request body.', 400);

	const entity = parseEntityFromBody(body);
	if (!entity)
		return errorResponse('entity_type (artist|album|track) and artist are required.', 400);

	const rawTags = body.tags;
	if (!Array.isArray(rawTags) || rawTags.some((t) => typeof t !== 'string')) {
		return errorResponse('tags must be an array of strings.', 400);
	}

	const visibility = body.visibility === undefined ? 'public' : parseTagVisibility(body.visibility);
	if (!visibility) {
		return errorResponse('visibility must be public, unlisted, or followers.', 400);
	}

	try {
		const tags = addActorEntityTags({
			actorId: locals.user.actor.id,
			entityType: entity.entityType,
			artist: entity.artist,
			album: entity.album,
			track: entity.track,
			tags: rawTags as string[],
			visibility
		});
		return json({ tags }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof TagValidationError) {
			return errorResponse(err.message, err.status);
		}
		throw err;
	}
};

export const DELETE: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) return errorResponse('Authentication required.', 401);

	const body = await readJsonBody(request);
	if (!body) return errorResponse('Invalid JSON request body.', 400);

	const entity = parseEntityFromBody(body);
	if (!entity)
		return errorResponse('entity_type (artist|album|track) and artist are required.', 400);

	const tag = typeof body.tag === 'string' ? body.tag.trim() : '';
	if (!tag) return errorResponse('tag is required.', 400);

	try {
		const tags = removeActorEntityTag({
			actorId: locals.user.actor.id,
			entityType: entity.entityType,
			artist: entity.artist,
			album: entity.album,
			track: entity.track,
			tag
		});
		return json({ tags }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof TagValidationError) {
			return errorResponse(err.message, err.status);
		}
		throw err;
	}
};
