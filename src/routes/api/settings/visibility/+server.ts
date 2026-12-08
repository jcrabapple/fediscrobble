import { error, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { localAccounts } from '#lib/server/db/schema';
import type { ScrobbleVisibility } from '#lib/server/scrobble';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as { visibility?: string } | null;
	const visibility = body?.visibility as ScrobbleVisibility | undefined;
	if (!visibility || !['public', 'unlisted', 'followers'].includes(visibility)) {
		error(400, 'visibility must be public, unlisted, or followers');
	}

	await db
		.update(localAccounts)
		.set({ defaultVisibility: visibility })
		.where(eq(localAccounts.actorId, locals.user.actor.id));

	return json({ defaultVisibility: visibility });
};
