import { error, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { consumeMobileAuthCode, issueDeviceApiToken } from '#lib/server/auth';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';
import { resolvePublicProfileWebUrl } from '#lib/server/public-api';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };

export const POST: RequestHandler = async ({ request, url }) => {
	const body = (await request.json().catch(() => null)) as {
		code?: unknown;
		code_verifier?: unknown;
		device_name?: unknown;
	} | null;

	const code = typeof body?.code === 'string' ? body.code.trim() : '';
	const verifier = typeof body?.code_verifier === 'string' ? body.code_verifier.trim() : '';
	const deviceName =
		typeof body?.device_name === 'string' && body.device_name.trim()
			? body.device_name.trim()
			: 'FediScrobble Android';

	if (!code || !verifier) {
		error(400, 'code and code_verifier are required');
	}

	const consumed = await consumeMobileAuthCode(code, verifier);
	if (!consumed) {
		error(401, 'Invalid, expired, or unverified mobile authorization code');
	}

	const [row] = await db
		.select({
			actor: actors,
			account: localAccounts
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(localAccounts.actorId, consumed.actorId))
		.limit(1);

	if (!row) {
		error(404, 'Account not found');
	}

	const token = await issueDeviceApiToken(row.actor.id, deviceName);
	const origin = getPublicOrigin(url.origin);

	return json(
		{
			token,
			actor: {
				username: row.account.username,
				handle: row.actor.handle,
				display_name: row.actor.displayName || row.account.username,
				avatar_url: row.actor.avatarUrl,
				profile_url: resolvePublicProfileWebUrl(row.actor, row.account.username, origin),
				instance_domain: row.account.instanceDomain,
				default_visibility: row.account.defaultVisibility,
				require_follow_approval: row.account.requireFollowApproval
			}
		},
		{ headers: PRIVATE_NO_STORE }
	);
};
