import { error, json } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { mirrors } from '#lib/server/db/schema';
import {
	decryptMirrorSecret,
	encryptMirrorSecret,
	invalidateAtProtoSessionCache,
	resolveAtProtoIdentity,
	verifyAtProtoCredentials
} from '#lib/server/atproto';
import { revokeAtProtoOAuthToken } from '#lib/server/atproto-oauth';
import { assertPublicHttpUrl, getPublicOrigin } from '#lib/server/url';

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const [mirror] = await db
		.select()
		.from(mirrors)
		.where(and(eq(mirrors.actorId, locals.user.actor.id), eq(mirrors.provider, 'atproto')))
		.limit(1);

	if (!mirror) {
		return json({ mirror: null });
	}

	const hasOAuthSession = Boolean(
		mirror.authMode === 'oauth' && mirror.oauthAccessTokenEnc && mirror.oauthDpopKeyEnc
	);

	return json(
		{
			mirror: {
				id: mirror.id,
				handle: mirror.handle,
				did: mirror.did,
				pdsUrl: mirror.pdsUrl,
				authMode: hasOAuthSession ? 'oauth' : 'app_password',
				hasOAuthSession,
				hasAppPassword: Boolean(mirror.credentialsEnc),
				syncOutbound: mirror.syncOutbound,
				syncInbound: mirror.syncInbound,
				enabled: mirror.enabled,
				lastSyncAt: mirror.lastSyncAt,
				lastError: mirror.lastError
			}
		},
		{ headers: { 'Cache-Control': 'private, no-store' } }
	);
};

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		handle?: string;
		pdsUrl?: string;
		did?: string;
		appPassword?: string;
		syncOutbound?: boolean;
		syncInbound?: boolean;
		enabled?: boolean;
	} | null;

	const [existing] = await db
		.select()
		.from(mirrors)
		.where(and(eq(mirrors.actorId, locals.user.actor.id), eq(mirrors.provider, 'atproto')))
		.limit(1);

	if (!body?.handle?.trim() && !body?.did?.trim() && !existing?.handle && !existing?.did) {
		error(400, 'ATProto handle (e.g. alice.bsky.social) or DID is required');
	}

	try {
		let handle = (body?.handle || existing?.handle || '').trim().replace(/^@/, '').toLowerCase();
		let did = (body?.did || existing?.did || '').trim();
		let pdsUrl = (body?.pdsUrl || existing?.pdsUrl || '').trim();

		const handleChanged = Boolean(body?.handle?.trim()) && handle !== (existing?.handle ?? '');

		if (!did || !pdsUrl || handleChanged) {
			const resolved = await resolveAtProtoIdentity(
				handleChanged ? handle : did || handle,
				body?.pdsUrl?.trim() || undefined
			);
			handle = resolved.handle;
			did = resolved.did;
			pdsUrl = resolved.pdsUrl;
		} else {
			if (!/^did:[a-z]+:[a-zA-Z0-9._:%-]+$/.test(did)) {
				error(400, 'Invalid DID format');
			}
			pdsUrl = assertPublicHttpUrl(pdsUrl, 'PDS URL').origin;
		}

		const incomingAppPassword = body?.appPassword?.trim() || '';
		const existingHasOAuth = Boolean(
			existing &&
			existing.authMode === 'oauth' &&
			existing.oauthAccessTokenEnc &&
			existing.oauthDpopKeyEnc &&
			!handleChanged
		);

		const useOAuth = existingHasOAuth && !incomingAppPassword;
		const credentialsEnc = useOAuth
			? ''
			: incomingAppPassword
				? encryptMirrorSecret(incomingAppPassword)
				: (existing?.credentialsEnc ?? '');

		const syncOutbound = Boolean(body?.syncOutbound);
		if (syncOutbound && !useOAuth && !credentialsEnc) {
			error(
				400,
				'Connect with Bluesky OAuth or provide an App Password to enable outbound mirroring'
			);
		}

		if (syncOutbound && !useOAuth && credentialsEnc) {
			const plainPassword = incomingAppPassword || decryptMirrorSecret(credentialsEnc);
			const verified = await verifyAtProtoCredentials(pdsUrl, handle || did, plainPassword);
			if (did && verified.did !== did) {
				error(400, 'ATProto App Password does not match the specified DID');
			}
			did = verified.did;
		}

		invalidateAtProtoSessionCache(locals.user.actor.id);

		const syncInbound = body?.syncInbound ?? existing?.syncInbound ?? true;
		const enabled = body?.enabled ?? true;
		const authMode = useOAuth ? 'oauth' : 'app_password';

		const oauthFields = useOAuth
			? {}
			: {
					oauthAccessTokenEnc: null,
					oauthRefreshTokenEnc: null,
					oauthDpopKeyEnc: null,
					oauthIssuer: null,
					oauthTokenEndpoint: null,
					oauthRevocationEndpoint: null,
					oauthTokenExpiresAt: null,
					oauthDpopNonce: null
				};

		await db
			.insert(mirrors)
			.values({
				actorId: locals.user.actor.id,
				provider: 'atproto',
				handle,
				did,
				pdsUrl,
				credentialsEnc,
				authMode,
				...oauthFields,
				syncOutbound,
				syncInbound,
				enabled,
				lastError: null
			})
			.onConflictDoUpdate({
				target: [mirrors.actorId, mirrors.provider],
				set: {
					handle,
					did,
					pdsUrl,
					credentialsEnc,
					authMode,
					...oauthFields,
					syncOutbound,
					syncInbound,
					enabled,
					lastError: null
				}
			});

		return json({
			status: 'ok',
			mirror: {
				handle,
				did,
				pdsUrl,
				authMode,
				hasOAuthSession: useOAuth,
				hasAppPassword: Boolean(credentialsEnc),
				syncOutbound,
				syncInbound,
				enabled
			}
		});
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err) throw err;
		error(400, err instanceof Error ? err.message : 'Failed to configure ATProto bridge');
	}
};

export const DELETE: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const [existing] = await db
		.select()
		.from(mirrors)
		.where(and(eq(mirrors.actorId, locals.user.actor.id), eq(mirrors.provider, 'atproto')))
		.limit(1);

	if (existing && existing.authMode === 'oauth' && existing.oauthDpopKeyEnc) {
		const revocationEndpoint = existing.oauthRevocationEndpoint;
		const tokenToRevoke = existing.oauthRefreshTokenEnc || existing.oauthAccessTokenEnc;
		if (revocationEndpoint && tokenToRevoke) {
			try {
				const plainToken = decryptMirrorSecret(tokenToRevoke);
				const dpopKeyJwk = decryptMirrorSecret(existing.oauthDpopKeyEnc);
				const clientId = `${getPublicOrigin(url.origin)}/oauth-client-metadata.json`;
				await revokeAtProtoOAuthToken({
					token: plainToken,
					dpopKeyJwk,
					revocationEndpoint,
					clientId,
					dpopNonce: existing.oauthDpopNonce ?? undefined
				});
			} catch {
				// Best-effort revocation; proceed with deleting local credentials
			}
		}
	}

	await db
		.delete(mirrors)
		.where(and(eq(mirrors.actorId, locals.user.actor.id), eq(mirrors.provider, 'atproto')));

	invalidateAtProtoSessionCache(locals.user.actor.id);

	return json({ status: 'removed' });
};
