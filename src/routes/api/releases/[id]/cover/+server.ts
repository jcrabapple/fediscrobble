import { error, json } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { releases, scrobbles } from '#lib/server/db/schema';

function isPrivateHost(hostname: string): boolean {
	const h = hostname.toLowerCase();
	return (
		h === 'localhost' ||
		h === '[::1]' ||
		h === '0.0.0.0' ||
		/^127\./.test(h) ||
		/^10\./.test(h) ||
		/^192\.168\./.test(h) ||
		/^169\.254\./.test(h) ||
		/^172\.(?:1[6-9]|2\d|3[01])\./.test(h)
	);
}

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
		if (isPrivateHost(parsed.hostname)) {
			error(400, 'Private or loopback cover URLs are not allowed');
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
