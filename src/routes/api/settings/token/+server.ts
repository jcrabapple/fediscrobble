import { json, error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { generateScrobbleToken, hashScrobbleToken } from '#lib/server/auth';
import { db } from '#lib/server/db';
import { lastfmSessions, localAccounts } from '#lib/server/db/schema';

export const POST: RequestHandler = ({ locals }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const token = generateScrobbleToken();
	const tokenHash = hashScrobbleToken(token);

	db.transaction((tx) => {
		tx.update(localAccounts)
			.set({ scrobbleTokenHash: tokenHash })
			.where(eq(localAccounts.actorId, locals.user!.actor.id))
			.run();
		// Revoke any Audioscrobbler 2.0 mobile session keys minted from the previous token
		tx.delete(lastfmSessions).where(eq(lastfmSessions.actorId, locals.user!.actor.id)).run();
	});

	return json({ token }, { headers: { 'Cache-Control': 'private, no-store' } });
};
