import { error, json } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { releases, scrobbles } from '#lib/server/db/schema';
import { assertPublicHttpUrl } from '#lib/server/url';

export const POST: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as { coverUrl?: string | null } | null;
	if (!body || !('coverUrl' in body)) {
		error(400, 'coverUrl is required');
	}

	let customCoverUrl: string | null = null;
	if (body.coverUrl && body.coverUrl.trim()) {
		try {
			customCoverUrl = assertPublicHttpUrl(body.coverUrl, 'cover URL').toString();
		} catch (err) {
			error(400, err instanceof Error ? err.message : 'Invalid cover URL');
		}
	}

	const [existing] = await db
		.select({ id: releases.id })
		.from(releases)
		.where(eq(releases.id, params.id))
		.limit(1);

	if (!existing) {
		error(404, 'Release not found');
	}

	const [userPlay] = await db
		.select({ id: scrobbles.id })
		.from(scrobbles)
		.where(and(eq(scrobbles.actorId, locals.user.actor.id), eq(scrobbles.releaseId, params.id)))
		.limit(1);

	if (!userPlay) {
		error(403, 'You can only pin cover art for releases you have scrobbled');
	}

	await db.update(releases).set({ customCoverUrl }).where(eq(releases.id, params.id));

	return json({ id: params.id, customCoverUrl });
};
