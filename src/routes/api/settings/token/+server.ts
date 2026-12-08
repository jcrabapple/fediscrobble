import { json, error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { generateScrobbleToken, hashScrobbleToken } from '#lib/server/auth';
import { db } from '#lib/server/db';
import { localAccounts } from '#lib/server/db/schema';

export const POST: RequestHandler = async ({ locals }) => {
	if (!locals.user) {
		throw error(401, 'Authentication required');
	}

	const token = generateScrobbleToken();
	const tokenHash = hashScrobbleToken(token);

	await db
		.update(localAccounts)
		.set({ scrobbleTokenHash: tokenHash })
		.where(eq(localAccounts.actorId, locals.user.actor.id));

	return json({ token });
};
