import { error, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import {
	consumeOAuthState,
	createSession,
	ensureOAuthApp,
	sanitizeUsername
} from '#lib/server/auth';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/federation';

interface MastodonAccount {
	id: string;
	username: string;
	acct: string;
	display_name?: string;
	avatar?: string;
	url?: string;
	note?: string;
}

export const GET: RequestHandler = async ({ url, cookies }) => {
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	if (!code || !state) {
		throw error(400, 'Missing OAuth code or state');
	}

	const oauthState = await consumeOAuthState(state);
	if (!oauthState) {
		throw error(400, 'Invalid or expired OAuth state');
	}

	const { instanceDomain, redirectUri } = oauthState;
	const app = await ensureOAuthApp(instanceDomain, redirectUri);

	const tokenResp = await fetch(`https://${instanceDomain}/oauth/token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			client_id: app.clientId,
			client_secret: app.clientSecret,
			redirect_uri: redirectUri,
			grant_type: 'authorization_code',
			code,
			scope: 'read:accounts read:follows write:statuses'
		})
	});

	if (!tokenResp.ok) {
		throw error(502, `OAuth token exchange failed on ${instanceDomain}`);
	}

	const tokenData = (await tokenResp.json()) as { access_token: string };
	const credResp = await fetch(`https://${instanceDomain}/api/v1/accounts/verify_credentials`, {
		headers: { Authorization: `Bearer ${tokenData.access_token}` }
	});

	if (!credResp.ok) {
		throw error(502, `Failed to verify account credentials on ${instanceDomain}`);
	}

	const profile = (await credResp.json()) as MastodonAccount;
	const mastodonActorUri = profile.url || `https://${instanceDomain}/@${profile.username}`;
	const publicOrigin = getPublicOrigin(url.origin);

	const [existingAccount] = await db
		.select()
		.from(localAccounts)
		.where(eq(localAccounts.mastodonActorUri, mastodonActorUri))
		.limit(1);

	let actorId: string;

	if (existingAccount) {
		actorId = existingAccount.actorId;
		await db
			.update(actors)
			.set({
				displayName: profile.display_name || existingAccount.username,
				avatarUrl: profile.avatar || null,
				updatedAt: new Date()
			})
			.where(eq(actors.id, actorId));
		await db
			.update(localAccounts)
			.set({ accessToken: tokenData.access_token })
			.where(eq(localAccounts.actorId, actorId));
	} else {
		let candidate = sanitizeUsername(profile.username);
		const [collision] = await db
			.select({ username: localAccounts.username })
			.from(localAccounts)
			.where(eq(localAccounts.username, candidate))
			.limit(1);

		if (collision) {
			candidate = sanitizeUsername(`${profile.username}_${instanceDomain.replace(/\./g, '_')}`);
		}

		const localUri = `${publicOrigin}/users/${encodeURIComponent(candidate)}`;
		const localDomain = new URL(publicOrigin).host;

		const [insertedActor] = await db
			.insert(actors)
			.values({
				uri: localUri,
				handle: `@${candidate}@${localDomain}`,
				displayName: profile.display_name || candidate,
				summary: `Music scrobbler for @${profile.username}@${instanceDomain}`,
				avatarUrl: profile.avatar || null,
				isLocal: true,
				inboxUri: `${localUri}/inbox`,
				sharedInboxUri: `${publicOrigin}/inbox`
			})
			.returning({ id: actors.id });

		actorId = insertedActor.id;

		await db.insert(localAccounts).values({
			actorId,
			username: candidate,
			instanceDomain,
			mastodonActorUri,
			accessToken: tokenData.access_token
		});
	}

	await createSession(actorId, cookies, url.protocol === 'https:');
	throw redirect(302, '/');
};
