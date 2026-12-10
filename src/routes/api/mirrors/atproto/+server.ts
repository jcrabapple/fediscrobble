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
import { assertPublicHttpUrl } from '#lib/server/url';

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

	return json(
		{
			mirror: {
				id: mirror.id,
				handle: mirror.handle,
				did: mirror.did,
				pdsUrl: mirror.pdsUrl,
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

	if (!body?.handle?.trim() && !body?.did?.trim()) {
		error(400, 'ATProto handle (e.g. alice.bsky.social) or DID is required');
	}

	try {
		let handle = (body.handle || '').trim().replace(/^@/, '').toLowerCase();
		let did = (body.did || '').trim();
		let pdsUrl = (body.pdsUrl || '').trim();

		if (!did || !pdsUrl) {
			const resolved = await resolveAtProtoIdentity(did || handle, pdsUrl || undefined);
			handle = resolved.handle;
			did = resolved.did;
			pdsUrl = resolved.pdsUrl;
		} else {
			if (!/^did:[a-z]+:[a-zA-Z0-9._:%-]+$/.test(did)) {
				error(400, 'Invalid DID format');
			}
			pdsUrl = assertPublicHttpUrl(pdsUrl, 'PDS URL').origin;
		}

		const [existing] = await db
			.select()
			.from(mirrors)
			.where(and(eq(mirrors.actorId, locals.user.actor.id), eq(mirrors.provider, 'atproto')))
			.limit(1);

		const credentialsEnc = body.appPassword?.trim()
			? encryptMirrorSecret(body.appPassword.trim())
			: (existing?.credentialsEnc ?? '');

		const syncOutbound = Boolean(body.syncOutbound);
		if (syncOutbound && !credentialsEnc) {
			error(400, 'An ATProto App Password is required to enable outbound mirroring');
		}

		if (syncOutbound && credentialsEnc) {
			const plainPassword = body.appPassword?.trim() || decryptMirrorSecret(credentialsEnc);
			const verified = await verifyAtProtoCredentials(pdsUrl, handle || did, plainPassword);
			if (did && verified.did !== did) {
				error(400, 'ATProto App Password does not match the specified DID');
			}
			did = verified.did;
		}

		invalidateAtProtoSessionCache(locals.user.actor.id);

		const syncInbound = body.syncInbound ?? true;
		const enabled = body.enabled ?? true;

		await db
			.insert(mirrors)
			.values({
				actorId: locals.user.actor.id,
				provider: 'atproto',
				handle,
				did,
				pdsUrl,
				credentialsEnc,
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

export const DELETE: RequestHandler = async ({ locals }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	await db
		.delete(mirrors)
		.where(and(eq(mirrors.actorId, locals.user.actor.id), eq(mirrors.provider, 'atproto')));

	invalidateAtProtoSessionCache(locals.user.actor.id);

	return json({ status: 'removed' });
};
