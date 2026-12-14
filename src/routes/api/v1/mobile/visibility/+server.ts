import { error, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { localAccounts } from '#lib/server/db/schema';
import { broadcastActorUpdate } from '#lib/server/federation';
import {
	extractAuthToken,
	findAccountByScrobbleToken,
	type ScrobbleVisibility
} from '#lib/server/scrobble';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };

export const PATCH: RequestHandler = async ({ request, url }) => {
	const token = extractAuthToken(request, url);
	if (!token) {
		error(401, 'Missing authorization token');
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		error(401, 'Invalid authorization token');
	}

	const body = (await request.json().catch(() => null)) as {
		visibility?: string;
		require_follow_approval?: boolean;
	} | null;

	const visibility = body?.visibility as ScrobbleVisibility | undefined;
	if (!visibility || !['public', 'unlisted', 'followers'].includes(visibility)) {
		error(400, 'visibility must be public, unlisted, or followers');
	}

	const requireFollowApproval =
		visibility === 'followers'
			? true
			: typeof body?.require_follow_approval === 'boolean'
				? body.require_follow_approval
				: match.account.requireFollowApproval;

	await db
		.update(localAccounts)
		.set({
			defaultVisibility: visibility,
			requireFollowApproval
		})
		.where(eq(localAccounts.actorId, match.actor.id));

	void broadcastActorUpdate(match.account.username);

	return json(
		{
			default_visibility: visibility,
			require_follow_approval: requireFollowApproval
		},
		{ headers: PRIVATE_NO_STORE }
	);
};
