import { eq, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';
import { buildRotationOrderedCollection, getRotationCrate } from '#lib/server/taste';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, request, url }) => {
	const lowerId = params.identifier.trim().toLowerCase();
	const [row] = await db
		.select({
			actor: actors,
			username: localAccounts.username
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(sql`lower(${localAccounts.username}) = ${lowerId}`)
		.limit(1);

	if (!row) {
		return new Response('Actor not found', { status: 404, headers: CORS_HEADERS });
	}

	const accept = (request?.headers.get('accept') || '').toLowerCase();
	const wantsActivityJson =
		accept.includes('application/activity+json') ||
		accept.includes('application/ld+json') ||
		accept.includes('application/json');
	if (accept.includes('text/html') && !wantsActivityJson) {
		return new Response(null, {
			status: 302,
			headers: {
				...CORS_HEADERS,
				Location: `/users/${encodeURIComponent(row.username)}#rotation`,
				Vary: 'Accept'
			}
		});
	}

	const origin = getPublicOrigin(url.origin);
	const items = await getRotationCrate(row.actor.id);
	const collection = buildRotationOrderedCollection(origin, row.username, row.actor.uri, items);

	return new Response(JSON.stringify(collection, null, 2), {
		status: 200,
		headers: {
			...CORS_HEADERS,
			'Content-Type': 'application/activity+json; charset=utf-8',
			'Cache-Control': 'public, max-age=60',
			Vary: 'Accept'
		}
	});
};
