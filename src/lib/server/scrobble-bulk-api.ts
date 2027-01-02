import { json } from '@sveltejs/kit';
import { EditRuleError } from './edit-rules';
import {
	bulkDeleteScrobbles,
	bulkEditScrobbles,
	type BulkEditScrobblesInput,
	type ArtistMbidCredit
} from './scrobble';

export const BULK_NO_STORE = { 'Cache-Control': 'private, no-store' };

function err(message: string, status: number): Response {
	return json({ error: message }, { status, headers: BULK_NO_STORE });
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
	const raw: unknown = await request.json().catch(() => null);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	return raw as Record<string, unknown>;
}

function asStringOrUndefined(raw: unknown): string | undefined {
	return typeof raw === 'string' ? raw : undefined;
}

function asNullableString(raw: unknown): string | null | undefined {
	if (raw === undefined) return undefined;
	if (raw === null) return null;
	return typeof raw === 'string' ? raw : undefined;
}

export async function handleBulkEdit(actorId: string, request: Request): Promise<Response> {
	const body = await readJsonObject(request);
	if (!body) return err('Invalid JSON request body.', 400);

	const rawMatch = body.match;
	if (!rawMatch || typeof rawMatch !== 'object' || Array.isArray(rawMatch)) {
		return err('match object is required.', 400);
	}
	const rawUpdate = body.update;
	if (!rawUpdate || typeof rawUpdate !== 'object' || Array.isArray(rawUpdate)) {
		return err('update object is required.', 400);
	}

	const matchObj = rawMatch as Record<string, unknown>;
	const updateObj = rawUpdate as Record<string, unknown>;

	const scrobbleIds = Array.isArray(matchObj.scrobble_ids)
		? matchObj.scrobble_ids.filter((v): v is string => typeof v === 'string')
		: undefined;
	const excludeScrobbleIds = Array.isArray(matchObj.exclude_scrobble_ids)
		? matchObj.exclude_scrobble_ids.filter((v): v is string => typeof v === 'string')
		: undefined;

	let artistMbids: ArtistMbidCredit[] | null | undefined = undefined;
	if (updateObj.artist_mbids !== undefined) {
		if (updateObj.artist_mbids === null) {
			artistMbids = null;
		} else if (Array.isArray(updateObj.artist_mbids)) {
			artistMbids = updateObj.artist_mbids
				.filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object')
				.map((v) => ({
					name: typeof v.name === 'string' ? v.name : '',
					mbid: typeof v.mbid === 'string' ? v.mbid : null
				}))
				.filter((v) => v.name.trim().length > 0);
		} else {
			return err('update.artist_mbids must be an array or null.', 400);
		}
	}

	const input: BulkEditScrobblesInput = {
		match: {
			scrobbleIds,
			excludeScrobbleIds,
			artist: asStringOrUndefined(matchObj.artist),
			track: asStringOrUndefined(matchObj.track),
			album: asStringOrUndefined(matchObj.album),
			matchEmptyAlbum: Boolean(matchObj.match_empty_album)
		},
		update: {
			artist: asStringOrUndefined(updateObj.artist),
			track: asStringOrUndefined(updateObj.track),
			album: asNullableString(updateObj.album),
			albumArtist: asNullableString(updateObj.album_artist),
			recordingMbid: asNullableString(updateObj.recording_mbid),
			releaseMbid: asNullableString(updateObj.release_mbid),
			trackMbId: asNullableString(updateObj.track_mbid),
			artistMbids,
			isrc: asNullableString(updateObj.isrc),
			originUrl: asNullableString(updateObj.origin_url)
		},
		rememberRule: Boolean(body.remember_rule)
	};

	let result: ReturnType<typeof bulkEditScrobbles>;
	try {
		result = bulkEditScrobbles(actorId, input);
	} catch (e) {
		if (e instanceof EditRuleError) {
			return err(e.message, e.status);
		}
		throw e;
	}
	if (result.status === 'invalid') {
		return err(result.error, 400);
	}
	return json({ updated: result.updated, rule_id: result.ruleId }, { headers: BULK_NO_STORE });
}

export async function handleBulkDelete(actorId: string, request: Request): Promise<Response> {
	const body = await readJsonObject(request);
	if (!body) return err('Invalid JSON request body.', 400);

	const rawIds = body.scrobble_ids;
	if (!Array.isArray(rawIds) || rawIds.some((v) => typeof v !== 'string')) {
		return err('scrobble_ids must be an array of strings.', 400);
	}

	const result = bulkDeleteScrobbles(actorId, rawIds as string[]);
	if (result.status === 'invalid') {
		return err(result.error, 400);
	}
	return json({ deleted: result.deleted }, { headers: BULK_NO_STORE });
}
