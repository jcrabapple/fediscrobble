import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { CORS_HEADERS, corsPreflight, resolvePublicActor } from '#lib/server/public-api';
import { addRotationItem, getRotationCrate, removeRotationItem } from '#lib/server/taste';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ locals, url }) => {
	const handle = url.searchParams.get('handle')?.trim();
	let actorId: string;

	if (handle) {
		const resolved = await resolvePublicActor(handle);
		if (!resolved) {
			return json({ error: 'Actor not found' }, { status: 404, headers: CORS_HEADERS });
		}
		actorId = resolved.actor.id;
	} else if (locals.user) {
		actorId = locals.user.actor.id;
	} else {
		return json(
			{ error: 'handle query parameter required' },
			{ status: 400, headers: CORS_HEADERS }
		);
	}

	const items = await getRotationCrate(actorId);
	return json({ items }, { headers: CORS_HEADERS });
};

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		artistName?: string;
		albumName?: string;
		coverUrl?: string | null;
		note?: string;
		releaseId?: string | null;
		source?: 'catalog' | 'custom';
	} | null;

	if (!body?.artistName?.trim() || !body?.albumName?.trim()) {
		error(400, 'artistName and albumName are required');
	}

	const source = body.source === 'catalog' || body.source === 'custom' ? body.source : undefined;

	try {
		const item = await addRotationItem(locals.user.actor.id, {
			artistName: body.artistName,
			albumName: body.albumName,
			coverUrl: body.coverUrl,
			note: body.note,
			releaseId: body.releaseId,
			source
		});
		return json({ item }, { status: 201 });
	} catch (err) {
		error(400, err instanceof Error ? err.message : 'Failed to add rotation item');
	}
};

export const DELETE: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as { id?: string } | null;
	if (!body?.id) {
		error(400, 'id is required');
	}

	await removeRotationItem(locals.user.actor.id, body.id);
	return json({ status: 'removed' });
};
