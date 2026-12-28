import { json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { releases } from '#lib/server/db/schema';
import { PRIVATE_NO_STORE, requireMobileAuth } from '#lib/server/mobile';
import { updateScrobbleMetadata } from '#lib/server/scrobble';

export const PATCH: RequestHandler = async ({ params, request, url }) => {
	const match = await requireMobileAuth(request, url);

	const scrobbleId = params.id?.trim();
	if (!scrobbleId) {
		return json({ error: 'Missing scrobble ID.' }, { status: 400, headers: PRIVATE_NO_STORE });
	}

	const rawBody: unknown = await request.json().catch(() => null);
	if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
		return json(
			{ error: 'Invalid JSON request body.' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}

	const body = rawBody as {
		track?: unknown;
		artist?: unknown;
		album?: unknown;
	};

	if (typeof body.track !== 'string') {
		return json({ error: 'Track name is required.' }, { status: 400, headers: PRIVATE_NO_STORE });
	}
	if (typeof body.artist !== 'string') {
		return json({ error: 'Artist name is required.' }, { status: 400, headers: PRIVATE_NO_STORE });
	}
	if (body.album !== undefined && body.album !== null && typeof body.album !== 'string') {
		return json(
			{ error: 'Album name must be a string.' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}

	const result = updateScrobbleMetadata(match.actor.id, scrobbleId, {
		trackName: body.track,
		artistName: body.artist,
		albumName: body.album ?? ''
	});

	if (result.status === 'invalid') {
		return json({ error: result.error }, { status: 400, headers: PRIVATE_NO_STORE });
	}

	if (result.status === 'not_found') {
		return json({ error: 'Scrobble not found.' }, { status: 404, headers: PRIVATE_NO_STORE });
	}

	if (result.status === 'forbidden') {
		return json(
			{ error: 'You can only edit your own scrobbles.' },
			{ status: 403, headers: PRIVATE_NO_STORE }
		);
	}

	let coverUrl: string | null = null;
	if (result.scrobble.releaseId) {
		const [releaseRow] = await db
			.select({ coverUrl: releases.coverUrl })
			.from(releases)
			.where(eq(releases.id, result.scrobble.releaseId))
			.limit(1);
		coverUrl = releaseRow?.coverUrl ?? null;
	}

	return json(
		{
			id: result.scrobble.id,
			track: result.scrobble.trackName,
			artist: result.scrobble.artistName,
			album: result.scrobble.albumName || null,
			cover_url: coverUrl
		},
		{ headers: PRIVATE_NO_STORE }
	);
};
