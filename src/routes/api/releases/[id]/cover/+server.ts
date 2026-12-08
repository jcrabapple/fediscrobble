import { error, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { releases } from '#lib/server/db/schema';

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
		let parsed: URL;
		try {
			parsed = new URL(body.coverUrl.trim());
		} catch {
			error(400, 'Invalid cover URL');
		}
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
			error(400, 'Cover URL must use http or https');
		}
		customCoverUrl = parsed.toString();
	}

	const [existing] = await db
		.select({ id: releases.id })
		.from(releases)
		.where(eq(releases.id, params.id))
		.limit(1);

	if (!existing) {
		error(404, 'Release not found');
	}

	await db.update(releases).set({ customCoverUrl }).where(eq(releases.id, params.id));

	return json({ id: params.id, customCoverUrl });
};
