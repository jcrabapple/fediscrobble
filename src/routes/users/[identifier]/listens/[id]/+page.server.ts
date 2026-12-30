import { error, fail, redirect } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { localAccounts, scrobbles } from '#lib/server/db/schema';
import { getSingleListenDetail } from '#lib/server/entities';
import { EditRuleError, upsertRememberedExactRule } from '#lib/server/edit-rules';
import { getPublicOrigin } from '#lib/server/federation';
import { deleteLbListen, recordLbFeedback } from '#lib/server/listenbrainz';
import { getActiveObsessionForViewer } from '#lib/server/reports';
import { bulkEditScrobbles, updateScrobbleMetadata } from '#lib/server/scrobble';
import type { ObsessionVisibility } from '#lib/obsession';

function parseVisibility(raw: string | null | undefined): ObsessionVisibility {
	if (raw === 'unlisted' || raw === 'followers') return raw;
	return 'public';
}

function formStr(formData: FormData, key: string): string {
	const val = formData.get(key);
	return typeof val === 'string' ? val.trim() : '';
}

async function resolveProfileOwner(identifier: string, locals: App.Locals) {
	if (!locals.user) {
		return {
			ok: false as const,
			status: 401 as const,
			error: 'You must be signed in to manage your listening history.'
		};
	}

	const lowerIdentifier = identifier.trim().toLowerCase();
	const [row] = await db
		.select({ actorId: localAccounts.actorId, username: localAccounts.username })
		.from(localAccounts)
		.where(sql`lower(${localAccounts.username}) = ${lowerIdentifier}`)
		.limit(1);

	if (!row) {
		return { ok: false as const, status: 404 as const, error: 'Listener not found.' };
	}

	if (locals.user.actor.id !== row.actorId) {
		return {
			ok: false as const,
			status: 403 as const,
			error: 'You can only manage listens on your own profile.'
		};
	}

	return { ok: true as const, actorId: row.actorId, username: row.username };
}

export async function _loadListenPermalinkPage(args: {
	identifier: string;
	id: string;
	url: URL;
	locals: App.Locals;
}) {
	const lowerIdentifier = args.identifier.trim().toLowerCase();
	const [account] = await db
		.select({
			actorId: localAccounts.actorId,
			username: localAccounts.username,
			instanceDomain: localAccounts.instanceDomain
		})
		.from(localAccounts)
		.where(sql`lower(${localAccounts.username}) = ${lowerIdentifier}`)
		.limit(1);

	if (!account) {
		error(404, 'Listen not found');
	}

	const publicOrigin = getPublicOrigin(args.url.origin);
	const listen = await getSingleListenDetail(args.id, {
		viewerActorId: args.locals.user?.actor.id ?? null,
		origin: publicOrigin,
		expectedActorId: account.actorId
	});

	if (!listen) {
		error(404, 'Listen not found');
	}

	const isOwner = args.locals.user?.actor.id === account.actorId;
	const viewerObsession =
		isOwner && args.locals.user
			? getActiveObsessionForViewer(args.locals.user.actor.id, true)
			: null;
	return {
		listen,
		isOwner,
		instanceDomain: isOwner ? account.instanceDomain : null,
		viewerObsession,
		defaultVisibility: parseVisibility(args.locals.user?.account.defaultVisibility),
		publicOrigin
	};
}

export async function _editListenAction(args: {
	identifier: string;
	id: string;
	request: Request;
	locals: App.Locals;
}) {
	const auth = await resolveProfileOwner(args.identifier, args.locals);
	if (!auth.ok) {
		return fail(auth.status, { action: 'editScrobble' as const, error: auth.error });
	}

	const formData = await args.request.formData();
	const trackName = formStr(formData, 'trackName');
	const artistName = formStr(formData, 'artistName');
	const albumName = formStr(formData, 'albumName');
	const recordingMbid = formStr(formData, 'recordingMbid');
	const releaseMbid = formStr(formData, 'releaseMbid');
	const isrc = formStr(formData, 'isrc');
	const albumArtist = formStr(formData, 'albumArtist');
	const rememberRule =
		formData.get('rememberRule') === 'on' || formData.get('rememberRule') === '1';
	const applyToMatching =
		formData.get('applyToMatching') === 'on' || formData.get('applyToMatching') === '1';

	const [original] = await db
		.select({
			artistName: scrobbles.artistName,
			trackName: scrobbles.trackName,
			albumName: scrobbles.albumName
		})
		.from(scrobbles)
		.where(and(eq(scrobbles.id, args.id), eq(scrobbles.actorId, auth.actorId)))
		.limit(1);

	const result = updateScrobbleMetadata(auth.actorId, args.id, {
		trackName,
		artistName,
		albumName,
		...(albumArtist ? { albumArtist } : {}),
		...(recordingMbid ? { recordingMbid } : {}),
		...(releaseMbid ? { releaseMbid } : {}),
		...(isrc ? { isrc } : {})
	});

	if (result.status === 'invalid') {
		return fail(400, { action: 'editScrobble' as const, error: result.error });
	}
	if (result.status === 'not_found') {
		return fail(404, { action: 'editScrobble' as const, error: 'Listen not found.' });
	}
	if (result.status === 'forbidden') {
		return fail(403, {
			action: 'editScrobble' as const,
			error: 'You can only edit your own listens.'
		});
	}

	let bulkUpdated = 0;
	let ruleId: string | null = null;
	try {
		if (applyToMatching && original) {
			const bulk = bulkEditScrobbles(auth.actorId, {
				match: {
					artist: original.artistName,
					track: original.trackName,
					album: original.albumName || undefined
				},
				update: {
					artist: artistName,
					track: trackName,
					album: albumName,
					...(albumArtist ? { albumArtist } : {}),
					...(recordingMbid ? { recordingMbid } : {}),
					...(releaseMbid ? { releaseMbid } : {}),
					...(isrc ? { isrc } : {})
				},
				rememberRule
			});
			if (bulk.status === 'ok') {
				bulkUpdated = bulk.updated;
				ruleId = bulk.ruleId;
			}
		} else if (rememberRule && original) {
			const rule = upsertRememberedExactRule({
				actorId: auth.actorId,
				matchArtist: original.artistName,
				matchTrack: original.trackName,
				matchAlbum: original.albumName || null,
				replaceArtist: artistName,
				replaceTrack: trackName,
				replaceAlbum: albumName,
				replaceAlbumArtist: albumArtist || null
			});
			ruleId = rule.id;
		}
	} catch (err) {
		if (err instanceof EditRuleError) {
			return fail(err.status, { action: 'editScrobble' as const, error: err.message });
		}
		throw err;
	}

	return {
		action: 'editScrobble' as const,
		ok: true as const,
		scrobbleId: result.scrobble.id,
		trackName: result.scrobble.trackName,
		artistName: result.scrobble.artistName,
		albumName: result.scrobble.albumName,
		bulkUpdated,
		ruleId
	};
}

export async function _deleteListenAction(args: {
	identifier: string;
	id: string;
	locals: App.Locals;
	useShortPrefix?: boolean;
}) {
	const auth = await resolveProfileOwner(args.identifier, args.locals);
	if (!auth.ok) {
		return fail(auth.status, { action: 'deleteScrobble' as const, error: auth.error });
	}

	const [target] = await db
		.select({ id: scrobbles.id, actorId: scrobbles.actorId })
		.from(scrobbles)
		.where(and(eq(scrobbles.id, args.id), eq(scrobbles.actorId, auth.actorId)))
		.limit(1);

	if (!target) {
		const [anyRow] = await db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(eq(scrobbles.id, args.id))
			.limit(1);
		if (anyRow) {
			return fail(403, {
				action: 'deleteScrobble' as const,
				error: 'You can only delete your own listens.'
			});
		}
		return fail(404, { action: 'deleteScrobble' as const, error: 'Listen not found.' });
	}

	await deleteLbListen({
		actorId: auth.actorId,
		recordingMsid: target.id
	});

	const prefix = args.useShortPrefix ? '/@' : '/users/';
	redirect(303, `${prefix}${encodeURIComponent(auth.username)}`);
}

export async function _toggleListenLoveAction(args: {
	identifier: string;
	id: string;
	request: Request;
	locals: App.Locals;
}) {
	const auth = await resolveProfileOwner(args.identifier, args.locals);
	if (!auth.ok) {
		return fail(auth.status, { action: 'toggleLove' as const, error: auth.error });
	}

	const formData = await args.request.formData();
	const rawScore = formStr(formData, 'score');
	if (rawScore !== '1' && rawScore !== '0') {
		return fail(400, { action: 'toggleLove' as const, error: 'Invalid feedback request.' });
	}

	const [target] = await db
		.select({
			id: scrobbles.id,
			actorId: scrobbles.actorId,
			trackName: scrobbles.trackName,
			artistName: scrobbles.artistName,
			albumName: scrobbles.albumName,
			durationMs: scrobbles.durationMs,
			recordingMbid: scrobbles.recordingMbid
		})
		.from(scrobbles)
		.where(eq(scrobbles.id, args.id))
		.limit(1);

	if (!target) {
		return fail(404, { action: 'toggleLove' as const, error: 'Listen not found.' });
	}
	if (target.actorId !== auth.actorId) {
		return fail(403, {
			action: 'toggleLove' as const,
			error: 'You can only love tracks on your own profile.'
		});
	}

	const score: 0 | 1 = rawScore === '1' ? 1 : 0;
	await recordLbFeedback({
		actorId: auth.actorId,
		recordingMbid: target.recordingMbid ?? null,
		recordingMsid: target.id,
		score,
		trackMetadata: {
			artist_name: target.artistName,
			track_name: target.trackName,
			release_name: target.albumName || null,
			additional_info: {
				duration_ms: target.durationMs ?? null
			}
		}
	});

	return {
		action: 'toggleLove' as const,
		ok: true as const,
		loved: score === 1
	};
}

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadListenPermalinkPage({
		identifier: params.identifier,
		id: params.id,
		url,
		locals
	});

export const actions: Actions = {
	editScrobble: ({ params, request, locals }) =>
		_editListenAction({ identifier: params.identifier, id: params.id, request, locals }),
	deleteScrobble: ({ params, url, locals }) =>
		_deleteListenAction({
			identifier: params.identifier,
			id: params.id,
			locals,
			useShortPrefix: url.pathname.startsWith('/@')
		}),
	toggleLove: ({ params, request, locals }) =>
		_toggleListenLoveAction({ identifier: params.identifier, id: params.id, request, locals })
};
