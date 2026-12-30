import { error, json } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { resolveAtProtoIdentity } from '#lib/server/atproto';
import {
	ATPROTO_OAUTH_COOKIE_NAME,
	isAtProtoOAuthEnabled,
	startAtProtoOAuthFlow
} from '#lib/server/atproto-oauth';
import { db } from '#lib/server/db';
import { mirrors } from '#lib/server/db/schema';
import { getPublicOrigin } from '#lib/server/url';

function parseOptionalBoolParam(raw: string | null): boolean | undefined {
	if (raw === null) return undefined;
	if (raw === '1' || raw === 'true') return true;
	if (raw === '0' || raw === 'false') return false;
	return undefined;
}

async function initiateOAuth(params: {
	actorId: string;
	publicOrigin: string;
	handleInput: string;
	syncInbound?: boolean;
	syncOutbound?: boolean;
}): Promise<{ authorizeUrl: string; encryptedCookie: string }> {
	if (!isAtProtoOAuthEnabled(params.publicOrigin)) {
		error(
			503,
			'ATProto OAuth requires a public HTTPS origin. Use the App Password fallback for local or HTTP servers.'
		);
	}

	const [existing] = await db
		.select()
		.from(mirrors)
		.where(and(eq(mirrors.actorId, params.actorId), eq(mirrors.provider, 'atproto')))
		.limit(1);

	const identifier = params.handleInput.trim() || existing?.handle || existing?.did || '';
	if (!identifier) {
		error(400, 'Bluesky handle (e.g. alice.bsky.social) or DID is required');
	}

	try {
		const resolved = await resolveAtProtoIdentity(identifier);
		return await startAtProtoOAuthFlow({
			actorId: params.actorId,
			handle: resolved.handle,
			did: resolved.did,
			pdsUrl: resolved.pdsUrl,
			publicOrigin: params.publicOrigin,
			syncInbound: params.syncInbound ?? existing?.syncInbound ?? true,
			syncOutbound: params.syncOutbound ?? existing?.syncOutbound ?? true
		});
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err) throw err;
		error(400, err instanceof Error ? err.message : 'Could not start Bluesky OAuth');
	}
}

export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const publicOrigin = getPublicOrigin(url.origin);
	const handleInput = url.searchParams.get('handle') ?? '';
	const syncInbound = parseOptionalBoolParam(url.searchParams.get('syncInbound'));
	const syncOutbound = parseOptionalBoolParam(url.searchParams.get('syncOutbound'));

	const flow = await initiateOAuth({
		actorId: locals.user.actor.id,
		publicOrigin,
		handleInput,
		syncInbound,
		syncOutbound
	});

	cookies.set(ATPROTO_OAUTH_COOKIE_NAME, flow.encryptedCookie, {
		path: '/api/mirrors/atproto/oauth/callback',
		httpOnly: true,
		sameSite: 'lax',
		secure: true,
		maxAge: 600
	});

	return new Response(null, {
		status: 302,
		headers: {
			Location: flow.authorizeUrl,
			'Cache-Control': 'private, no-store'
		}
	});
};

export const POST: RequestHandler = async ({ locals, url, request, cookies }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		handle?: unknown;
		syncInbound?: unknown;
		syncOutbound?: unknown;
	} | null;

	const publicOrigin = getPublicOrigin(url.origin);
	const handleInput = typeof body?.handle === 'string' ? body.handle : '';
	const syncInbound = typeof body?.syncInbound === 'boolean' ? body.syncInbound : undefined;
	const syncOutbound = typeof body?.syncOutbound === 'boolean' ? body.syncOutbound : undefined;

	const flow = await initiateOAuth({
		actorId: locals.user.actor.id,
		publicOrigin,
		handleInput,
		syncInbound,
		syncOutbound
	});

	cookies.set(ATPROTO_OAUTH_COOKIE_NAME, flow.encryptedCookie, {
		path: '/api/mirrors/atproto/oauth/callback',
		httpOnly: true,
		sameSite: 'lax',
		secure: true,
		maxAge: 600
	});

	return json(
		{ authorizeUrl: flow.authorizeUrl },
		{ headers: { 'Cache-Control': 'private, no-store' } }
	);
};
