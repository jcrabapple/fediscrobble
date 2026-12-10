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

	const body = (await request.json().catch(() => null)) as {
		visibility?: string;
		requireFollowApproval?: boolean;
	} | null;
	const visibility = body?.visibility as ScrobbleVisibility | undefined;
	if (!visibility || !['public', 'unlisted', 'followers'].includes(visibility)) {
		error(400, 'visibility must be public, unlisted, or followers');
	}

	// Switching to followers-only automatically enables follow approval so private circles stay private
	const requireFollowApproval =
		visibility === 'followers'
			? true
			: typeof body?.requireFollowApproval === 'boolean'
				? body.requireFollowApproval
				: locals.user.account.requireFollowApproval;

	await db
		.update(localAccounts)
		.set({
			defaultVisibility: visibility,
			requireFollowApproval
		})
		.where(eq(localAccounts.actorId, locals.user.actor.id));

	return json({
		defaultVisibility: visibility,
		requireFollowApproval
	});
};
