import { error, json } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { mirrors } from '#lib/server/db/schema';
import {
	clearStreamingMirrorBackoff,
	decryptStreamingCredentials,
	encryptStreamingCredentials,
	hasServerLastFmApiKey,
	isSpotifyConfigured,
	isStreamingProvider,
	listActorStreamingMirrors,
	serializeStreamingMirror,
	type LastFmCredentials,
	type ListenBrainzCredentials
} from '#lib/server/streaming';

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const items = await listActorStreamingMirrors(locals.user.actor.id);

	return json(
		{
			mirrors: items,
			config: {
				spotifyConfigured: isSpotifyConfigured(),
				hasServerLastFmApiKey: hasServerLastFmApiKey()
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
		provider?: unknown;
		username?: unknown;
		apiKey?: unknown;
		userToken?: unknown;
		enabled?: unknown;
	} | null;

	if (!body || !isStreamingProvider(body.provider)) {
		error(400, 'Provider must be one of: spotify, lastfm, listenbrainz');
	}

	const provider = body.provider;
	const actorId = locals.user.actor.id;

	const [existing] = await db
		.select()
		.from(mirrors)
		.where(and(eq(mirrors.actorId, actorId), eq(mirrors.provider, provider)))
		.limit(1);

	// Toggle-only update for an already-connected provider (including Spotify)
	const hasUsername = typeof body.username === 'string' && body.username.trim().length > 0;
	if (!hasUsername && typeof body.enabled === 'boolean') {
		if (!existing) {
			error(404, `No ${provider} streaming connection configured`);
		}
		const [updated] = await db
			.update(mirrors)
			.set({
				enabled: body.enabled
			})
			.where(eq(mirrors.id, existing.id))
			.returning();

		if (body.enabled) {
			clearStreamingMirrorBackoff(existing.id);
		}

		return json(
			{ status: 'ok', mirror: serializeStreamingMirror(updated) },
			{ headers: { 'Cache-Control': 'private, no-store' } }
		);
	}

	if (provider === 'spotify') {
		error(400, 'Use /api/mirrors/spotify/auth to connect your Spotify account');
	}

	const username = typeof body.username === 'string' ? body.username.trim() : '';
	if (!username) {
		error(400, `${provider === 'lastfm' ? 'Last.fm' : 'ListenBrainz'} username is required`);
	}
	if (username.length > 120) {
		error(400, 'Username is too long');
	}

	try {
		let credentialsEnc: string;

		if (provider === 'lastfm') {
			const existingCreds = existing?.credentialsEnc
				? decryptStreamingCredentials<LastFmCredentials>(existing.credentialsEnc)
				: null;
			const providedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
			const resolvedApiKey = providedKey || existingCreds?.apiKey?.trim() || '';

			if (!resolvedApiKey && !hasServerLastFmApiKey()) {
				error(400, 'A Last.fm API key is required when the server has no LASTFM_API_KEY set');
			}

			credentialsEnc = encryptStreamingCredentials({
				provider: 'lastfm',
				username,
				...(resolvedApiKey ? { apiKey: resolvedApiKey } : {})
			});
		} else {
			const existingCreds = existing?.credentialsEnc
				? decryptStreamingCredentials<ListenBrainzCredentials>(existing.credentialsEnc)
				: null;
			const providedToken = typeof body.userToken === 'string' ? body.userToken.trim() : '';
			const resolvedToken = providedToken || existingCreds?.userToken?.trim() || '';

			credentialsEnc = encryptStreamingCredentials({
				provider: 'listenbrainz',
				username,
				...(resolvedToken ? { userToken: resolvedToken } : {})
			});
		}

		const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;
		const usernameChanged = existing && existing.handle !== username;

		const [saved] = await db
			.insert(mirrors)
			.values({
				actorId,
				provider,
				handle: username,
				credentialsEnc,
				syncOutbound: false,
				syncInbound: true,
				enabled,
				lastError: null
			})
			.onConflictDoUpdate({
				target: [mirrors.actorId, mirrors.provider],
				set: {
					handle: username,
					credentialsEnc,
					syncOutbound: false,
					syncInbound: true,
					enabled,
					lastError: null,
					...(usernameChanged ? { watermarkAt: null } : {})
				}
			})
			.returning();

		clearStreamingMirrorBackoff(saved.id);

		return json(
			{ status: 'ok', mirror: serializeStreamingMirror(saved) },
			{ headers: { 'Cache-Control': 'private, no-store' } }
		);
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err) throw err;
		error(400, err instanceof Error ? err.message : `Failed to save ${provider} streaming sync`);
	}
};

export const DELETE: RequestHandler = async ({ locals, request, url }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	let rawProvider: unknown = url.searchParams.get('provider');
	if (!rawProvider) {
		const body = (await request.json().catch(() => null)) as { provider?: unknown } | null;
		rawProvider = body?.provider;
	}

	if (!isStreamingProvider(rawProvider)) {
		error(400, 'Provider must be one of: spotify, lastfm, listenbrainz');
	}

	const [existing] = await db
		.select({ id: mirrors.id })
		.from(mirrors)
		.where(and(eq(mirrors.actorId, locals.user.actor.id), eq(mirrors.provider, rawProvider)))
		.limit(1);

	if (existing) {
		await db.delete(mirrors).where(eq(mirrors.id, existing.id));
		clearStreamingMirrorBackoff(existing.id);
	}

	return json(
		{ status: 'removed', provider: rawProvider },
		{ headers: { 'Cache-Control': 'private, no-store' } }
	);
};
