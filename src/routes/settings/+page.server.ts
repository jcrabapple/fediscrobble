import { redirect } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { mirrors, scrobbles } from '#lib/server/db/schema';
import { isAtProtoOAuthEnabled } from '#lib/server/atproto-oauth';
import { getPublicOrigin } from '#lib/server/federation';
import { parseAccountPrefs } from '#lib/server/scheduler';
import {
	hasServerLastFmApiKey,
	isSpotifyConfigured,
	listActorStreamingMirrors
} from '#lib/server/streaming';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) {
		redirect(302, '/');
	}

	const { actor, account } = locals.user;
	const [mirrorRow, countRow, streamingMirrors] = await Promise.all([
		db
			.select()
			.from(mirrors)
			.where(and(eq(mirrors.actorId, actor.id), eq(mirrors.provider, 'atproto')))
			.limit(1)
			.then((r) => r[0] ?? null),
		db
			.select({ total: sql<number>`count(*)` })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, actor.id))
			.then((r) => r[0]),
		listActorStreamingMirrors(actor.id)
	]);

	let alsoKnownAs: string[] = [];
	if (actor.alsoKnownAsJson) {
		try {
			const parsed = JSON.parse(actor.alsoKnownAsJson) as unknown;
			if (Array.isArray(parsed)) {
				alsoKnownAs = parsed.filter((u): u is string => typeof u === 'string');
			}
		} catch {
			alsoKnownAs = [];
		}
	}

	const prefs = parseAccountPrefs(account.prefsJson);
	const publicOrigin = getPublicOrigin(url.origin);
	const atprotoOAuthEnabled = isAtProtoOAuthEnabled(publicOrigin);
	const atprotoHasOAuth = Boolean(
		mirrorRow &&
		mirrorRow.authMode === 'oauth' &&
		mirrorRow.oauthAccessTokenEnc &&
		mirrorRow.oauthDpopKeyEnc
	);

	return {
		publicOrigin,
		atprotoOAuthEnabled,
		account: {
			actorId: actor.id,
			username: account.username,
			handle: actor.handle,
			displayName: actor.displayName,
			avatarUrl: actor.avatarUrl,
			instanceDomain: account.instanceDomain,
			mastodonActorUri: account.mastodonActorUri,
			defaultVisibility: account.defaultVisibility,
			requireFollowApproval: account.requireFollowApproval,
			hasScrobbleToken: Boolean(account.scrobbleTokenHash),
			movedToUri: actor.movedToUri,
			totalScrobbles: Number(countRow?.total ?? 0)
		},
		weeklyDigest: prefs.weeklyDigest,
		hideFromNeighbors: prefs.hideFromNeighbors,
		applyEditRulesOnImport: prefs.applyEditRulesOnImport,
		atprotoMirror: mirrorRow
			? {
					handle: mirrorRow.handle,
					did: mirrorRow.did,
					pdsUrl: mirrorRow.pdsUrl,
					authMode: atprotoHasOAuth ? ('oauth' as const) : ('app_password' as const),
					hasOAuthSession: atprotoHasOAuth,
					hasAppPassword: Boolean(mirrorRow.credentialsEnc),
					syncOutbound: mirrorRow.syncOutbound,
					syncInbound: mirrorRow.syncInbound,
					enabled: mirrorRow.enabled,
					lastSyncAt: mirrorRow.lastSyncAt,
					lastError: mirrorRow.lastError
				}
			: null,
		streamingMirrors,
		streamingConfig: {
			spotifyConfigured: isSpotifyConfigured(),
			hasServerLastFmApiKey: hasServerLastFmApiKey()
		},
		alsoKnownAs
	};
};
