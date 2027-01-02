import { fail } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import { db } from './db';
import { localAccounts, scrobbles } from './db/schema';
import { EditRuleError, upsertRememberedExactRule } from './edit-rules';
import { deleteLbListen, recordLbFeedback } from './listenbrainz';
import { bulkEditScrobbles, updateScrobbleMetadata } from './scrobble';

export type ProfileEntityLabel = 'Scrobble' | 'Listen';
export type OwnerEntityLabel = 'spins' | 'listens';

export function formStr(formData: FormData, key: string): string {
	const val = formData.get(key);
	return typeof val === 'string' ? val.trim() : '';
}

export async function verifyProfileOwner(
	identifier: string,
	locals: App.Locals,
	entityLabel: OwnerEntityLabel = 'spins'
) {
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
			error: `You can only manage ${entityLabel} on your own profile.`
		};
	}

	return { ok: true as const, actorId: row.actorId, username: row.username };
}

function ownerLabelFor(entityLabel: ProfileEntityLabel): OwnerEntityLabel {
	return entityLabel === 'Listen' ? 'listens' : 'spins';
}

export async function deleteOwnedScrobble(args: {
	identifier: string;
	locals: App.Locals;
	scrobbleId?: string;
	request?: Request;
	entityLabel?: ProfileEntityLabel;
}) {
	const entityLabel = args.entityLabel ?? 'Scrobble';
	const auth = await verifyProfileOwner(args.identifier, args.locals, ownerLabelFor(entityLabel));
	if (!auth.ok) {
		return {
			ok: false as const,
			failure: fail(auth.status, { action: 'deleteScrobble' as const, error: auth.error })
		};
	}

	const scrobbleId =
		args.scrobbleId ?? (args.request ? formStr(await args.request.formData(), 'scrobbleId') : '');
	if (!scrobbleId) {
		return {
			ok: false as const,
			failure: fail(400, { action: 'deleteScrobble' as const, error: 'Missing scrobble ID.' })
		};
	}

	const [target] = await db
		.select({
			id: scrobbles.id,
			actorId: scrobbles.actorId,
			trackName: scrobbles.trackName
		})
		.from(scrobbles)
		.where(eq(scrobbles.id, scrobbleId))
		.limit(1);

	if (!target) {
		return {
			ok: false as const,
			failure: fail(404, {
				action: 'deleteScrobble' as const,
				error: `${entityLabel} not found.`
			})
		};
	}

	if (target.actorId !== auth.actorId) {
		return {
			ok: false as const,
			failure: fail(403, {
				action: 'deleteScrobble' as const,
				error: `You can only delete your own ${entityLabel.toLowerCase()}s.`
			})
		};
	}

	await deleteLbListen({
		actorId: auth.actorId,
		recordingMsid: target.id
	});

	return {
		ok: true as const,
		scrobbleId: target.id,
		trackName: target.trackName,
		username: auth.username
	};
}

export async function toggleOwnedScrobbleLove(args: {
	identifier: string;
	request: Request;
	locals: App.Locals;
	scrobbleId?: string;
	entityLabel?: ProfileEntityLabel;
}) {
	const entityLabel = args.entityLabel ?? 'Scrobble';
	const auth = await verifyProfileOwner(args.identifier, args.locals, ownerLabelFor(entityLabel));
	if (!auth.ok) {
		return fail(auth.status, { action: 'toggleLove' as const, error: auth.error });
	}

	const formData = await args.request.formData();
	const scrobbleId = args.scrobbleId ?? formStr(formData, 'scrobbleId');
	const rawScore = formStr(formData, 'score');
	if (!scrobbleId || (rawScore !== '1' && rawScore !== '0')) {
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
		.where(eq(scrobbles.id, scrobbleId))
		.limit(1);

	if (!target) {
		return fail(404, { action: 'toggleLove' as const, error: `${entityLabel} not found.` });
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
		scrobbleId: target.id,
		loved: score === 1,
		trackName: target.trackName
	};
}

export async function editOwnedScrobble(args: {
	identifier: string;
	request: Request;
	locals: App.Locals;
	scrobbleId?: string;
	entityLabel?: ProfileEntityLabel;
}) {
	const entityLabel = args.entityLabel ?? 'Scrobble';
	const auth = await verifyProfileOwner(args.identifier, args.locals, ownerLabelFor(entityLabel));
	if (!auth.ok) {
		return fail(auth.status, { action: 'editScrobble' as const, error: auth.error });
	}

	const formData = await args.request.formData();
	const scrobbleId = args.scrobbleId ?? formStr(formData, 'scrobbleId');
	const trackName = formStr(formData, 'trackName');
	const artistName = formStr(formData, 'artistName');
	const albumName = formStr(formData, 'albumName');
	const albumArtist = formStr(formData, 'albumArtist');
	const recordingMbid = formStr(formData, 'recordingMbid');
	const releaseMbid = formStr(formData, 'releaseMbid');
	const isrc = formStr(formData, 'isrc');
	const rememberRule =
		formData.get('rememberRule') === 'on' || formData.get('rememberRule') === '1';
	const applyToMatching =
		formData.get('applyToMatching') === 'on' || formData.get('applyToMatching') === '1';

	if (!scrobbleId) {
		return fail(400, {
			action: 'editScrobble' as const,
			error: 'Missing scrobble ID.',
			scrobbleId,
			trackName,
			artistName,
			albumName
		});
	}

	const [original] = await db
		.select({
			artistName: scrobbles.artistName,
			trackName: scrobbles.trackName,
			albumName: scrobbles.albumName
		})
		.from(scrobbles)
		.where(and(eq(scrobbles.id, scrobbleId), eq(scrobbles.actorId, auth.actorId)))
		.limit(1);

	const metadataPatch = {
		...(formData.has('albumArtist') ? { albumArtist: albumArtist || null } : {}),
		...(formData.has('recordingMbid') ? { recordingMbid: recordingMbid || null } : {}),
		...(releaseMbid ? { releaseMbid } : {}),
		...(formData.has('isrc') ? { isrc: isrc || null } : {})
	};

	const result = updateScrobbleMetadata(auth.actorId, scrobbleId, {
		trackName,
		artistName,
		albumName,
		...metadataPatch
	});

	if (result.status === 'invalid') {
		return fail(400, {
			action: 'editScrobble' as const,
			error: result.error,
			scrobbleId,
			trackName,
			artistName,
			albumName
		});
	}

	if (result.status === 'not_found') {
		return fail(404, {
			action: 'editScrobble' as const,
			error: `${entityLabel} not found.`,
			scrobbleId
		});
	}

	if (result.status === 'forbidden') {
		return fail(403, {
			action: 'editScrobble' as const,
			error: `You can only edit your own ${entityLabel.toLowerCase()}s.`,
			scrobbleId
		});
	}

	let bulkUpdated = 0;
	let ruleId: string | null = null;
	try {
		if (applyToMatching && original) {
			const bulk = bulkEditScrobbles(auth.actorId, {
				match: {
					excludeScrobbleIds: [scrobbleId],
					artist: original.artistName,
					track: original.trackName,
					album: original.albumName || undefined,
					matchEmptyAlbum: original.albumName === ''
				},
				update: {
					artist: artistName,
					track: trackName,
					album: albumName,
					...metadataPatch
				},
				rememberRule
			});
			if (bulk.status === 'invalid') {
				return fail(400, {
					action: 'editScrobble' as const,
					error: bulk.error,
					scrobbleId,
					trackName,
					artistName,
					albumName
				});
			}
			bulkUpdated = bulk.updated;
			ruleId = bulk.ruleId;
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
			return fail(err.status, {
				action: 'editScrobble' as const,
				error: err.message,
				scrobbleId,
				trackName,
				artistName,
				albumName
			});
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
