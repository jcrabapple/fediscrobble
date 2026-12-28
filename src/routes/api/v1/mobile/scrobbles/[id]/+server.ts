import { json } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { releases, scrobbles } from '#lib/server/db/schema';
import { EditRuleError, upsertRememberedExactRule } from '#lib/server/edit-rules';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import {
	bulkEditScrobbles,
	updateScrobbleMetadata,
	type ArtistMbidCredit
} from '#lib/server/scrobble';

function asNullableString(raw: unknown): string | null | undefined {
	if (raw === undefined) return undefined;
	if (raw === null) return null;
	return typeof raw === 'string' ? raw : undefined;
}

export const PATCH: RequestHandler = async ({ params, request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	const actorId = auth.actor.id;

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

	const body = rawBody as Record<string, unknown>;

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

	let artistMbids: ArtistMbidCredit[] | null | undefined = undefined;
	if (body.artist_mbids !== undefined) {
		if (body.artist_mbids === null) {
			artistMbids = null;
		} else if (Array.isArray(body.artist_mbids)) {
			artistMbids = body.artist_mbids
				.filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object')
				.map((v) => ({
					name: typeof v.name === 'string' ? v.name : '',
					mbid: typeof v.mbid === 'string' ? v.mbid : null
				}))
				.filter((v) => v.name.trim().length > 0);
		} else {
			return json(
				{ error: 'artist_mbids must be an array or null.' },
				{ status: 400, headers: PRIVATE_NO_STORE }
			);
		}
	}

	// Snapshot the original row so apply_to_matching can target the same pre-edit group
	const original = await db
		.select({
			artistName: scrobbles.artistName,
			trackName: scrobbles.trackName,
			albumName: scrobbles.albumName
		})
		.from(scrobbles)
		.where(and(eq(scrobbles.id, scrobbleId), eq(scrobbles.actorId, actorId)))
		.limit(1)
		.then((r) => r[0] ?? null);

	const result = updateScrobbleMetadata(actorId, scrobbleId, {
		trackName: body.track,
		artistName: body.artist,
		albumName: body.album ?? '',
		albumArtist: asNullableString(body.album_artist),
		recordingMbid: asNullableString(body.recording_mbid),
		releaseMbid: asNullableString(body.release_mbid),
		trackMbId: asNullableString(body.track_mbid),
		artistMbids,
		isrc: asNullableString(body.isrc),
		originUrl: asNullableString(body.origin_url)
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

	let bulkUpdated = 0;
	let ruleId: string | null = null;

	const shouldApplyToMatching = Boolean(body.apply_to_matching) && Boolean(original);
	const shouldRememberRule = Boolean(body.remember_rule) && Boolean(original);

	try {
		if (shouldApplyToMatching && original) {
			const bulkResult = bulkEditScrobbles(actorId, {
				match: {
					artist: original.artistName,
					track: original.trackName,
					album: original.albumName || undefined
				},
				update: {
					artist: body.artist,
					track: body.track,
					album: body.album ?? '',
					albumArtist: asNullableString(body.album_artist),
					recordingMbid: asNullableString(body.recording_mbid),
					releaseMbid: asNullableString(body.release_mbid),
					trackMbId: asNullableString(body.track_mbid),
					artistMbids,
					isrc: asNullableString(body.isrc),
					originUrl: asNullableString(body.origin_url)
				},
				rememberRule: shouldRememberRule
			});
			if (bulkResult.status === 'ok') {
				bulkUpdated = bulkResult.updated;
				ruleId = bulkResult.ruleId;
			}
		} else if (shouldRememberRule && original) {
			const albumArtistUpdate = asNullableString(body.album_artist);
			const rule = upsertRememberedExactRule({
				actorId,
				matchArtist: original.artistName,
				matchTrack: original.trackName,
				matchAlbum: original.albumName || null,
				replaceArtist: body.artist.trim(),
				replaceTrack: body.track.trim(),
				replaceAlbum: (body.album ?? '').trim(),
				replaceAlbumArtist: albumArtistUpdate ?? null
			});
			ruleId = rule.id;
		}
	} catch (err) {
		if (err instanceof EditRuleError) {
			return json({ error: err.message }, { status: err.status, headers: PRIVATE_NO_STORE });
		}
		throw err;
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
			album_artist: result.scrobble.albumArtist,
			recording_mbid: result.scrobble.recordingMbid,
			release_mbid: result.scrobble.releaseMbid,
			track_mbid: result.scrobble.trackMbId,
			artist_mbids: result.scrobble.artistMbids,
			isrc: result.scrobble.isrc,
			origin_url: result.scrobble.originUrl,
			cover_url: coverUrl,
			bulk_updated: bulkUpdated,
			rule_id: ruleId
		},
		{ headers: PRIVATE_NO_STORE }
	);
};
