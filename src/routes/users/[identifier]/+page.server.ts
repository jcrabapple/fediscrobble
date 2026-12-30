import { error, fail } from '@sveltejs/kit';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { MAX_ALBUM_BATCH_TRACKS } from '#lib/album-batch';
import { db } from '#lib/server/db';
import { actors, localAccounts, releases, scrobbles } from '#lib/server/db/schema';
import { EditRuleError, upsertRememberedExactRule } from '#lib/server/edit-rules';
import type { FeaturedPin } from '#lib/server/federation';
import { getPublicOrigin } from '#lib/server/federation';
import { deleteLbListen, getActorLikes, recordLbFeedback } from '#lib/server/listenbrainz';
import { attachObsessionCovers, getActiveObsessionForViewer } from '#lib/server/reports';
import { normalizeIsrc, normalizeMbid } from '#lib/server/musicbrainz';
import {
	bulkEditScrobbles,
	getActorCalendarMonths,
	getProfileStats,
	parseStatsPeriod,
	recordScrobble,
	recordScrobblesBatch,
	updateScrobbleMetadata,
	type ArtistMbidCredit,
	type ScrobbleInput,
	type ScrobbleVisibility
} from '#lib/server/scrobble';
import { getViewerFollowStatus } from '#lib/server/social';
import {
	computeTasteCompatibility,
	getActorMilestonesAndStreaks,
	getRotationCrate
} from '#lib/server/taste';

function formStr(formData: FormData, key: string): string {
	const val = formData.get(key);
	return typeof val === 'string' ? val.trim() : '';
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATETIME_RE =
	/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const ISO_DATETIME_WITH_TZ_RE =
	/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|z|[+-]\d{2}:?\d{2})$/;
const MAX_UNIX_TIMESTAMP_SEC = 32_503_680_000; // Year 3000 UTC
const MAX_SCROBBLE_FIELD_LEN = 300;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

function parseVisibility(raw: string | null | undefined): ScrobbleVisibility | null {
	if (raw === 'public' || raw === 'unlisted' || raw === 'followers') {
		return raw;
	}
	return null;
}

function isValidCalendarDateTime(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second: number
): boolean {
	if (
		year < 1970 ||
		year > 2100 ||
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > 31 ||
		hour < 0 ||
		hour > 23 ||
		minute < 0 ||
		minute > 59 ||
		second < 0 ||
		second > 59
	) {
		return false;
	}
	const probe = new Date(Date.UTC(year, month - 1, day));
	return (
		probe.getUTCFullYear() === year &&
		probe.getUTCMonth() === month - 1 &&
		probe.getUTCDate() === day
	);
}

function parseManualListenedAt(raw: string, tzOffsetRaw: string): Date | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;

	const tzMatch = ISO_DATETIME_WITH_TZ_RE.exec(trimmed);
	if (tzMatch) {
		const year = Number.parseInt(tzMatch[1], 10);
		const month = Number.parseInt(tzMatch[2], 10);
		const day = Number.parseInt(tzMatch[3], 10);
		const hour = Number.parseInt(tzMatch[4], 10);
		const minute = Number.parseInt(tzMatch[5], 10);
		const second = tzMatch[6] ? Number.parseInt(tzMatch[6], 10) : 0;
		if (!isValidCalendarDateTime(year, month, day, hour, minute, second)) {
			return null;
		}
		const parsed = new Date(trimmed);
		return Number.isNaN(parsed.getTime()) || parsed.getTime() < 0 ? null : parsed;
	}

	const localMatch = LOCAL_DATETIME_RE.exec(trimmed);
	if (localMatch) {
		const year = Number.parseInt(localMatch[1], 10);
		const month = Number.parseInt(localMatch[2], 10);
		const day = Number.parseInt(localMatch[3], 10);
		const hour = Number.parseInt(localMatch[4], 10);
		const minute = Number.parseInt(localMatch[5], 10);
		const second = localMatch[6] ? Number.parseInt(localMatch[6], 10) : 0;
		const ms = localMatch[7] ? Number.parseInt(localMatch[7].padEnd(3, '0'), 10) : 0;
		if (!isValidCalendarDateTime(year, month, day, hour, minute, second)) {
			return null;
		}

		const trimmedOffset = tzOffsetRaw.trim();
		if (/^-?\d+$/.test(trimmedOffset)) {
			const offsetMinutes = Number.parseInt(trimmedOffset, 10);
			if (Number.isSafeInteger(offsetMinutes) && offsetMinutes >= -840 && offsetMinutes <= 840) {
				const utcMs =
					Date.UTC(year, month - 1, day, hour, minute, second, ms) + offsetMinutes * 60_000;
				return utcMs >= 0 ? new Date(utcMs) : null;
			}
		}

		const parsed = new Date(year, month - 1, day, hour, minute, second, ms);
		return Number.isNaN(parsed.getTime()) || parsed.getTime() < 0 ? null : parsed;
	}

	return null;
}

function parseCursorParam(raw: string | null): number | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const parsed = Number.parseInt(trimmed, 10);
	return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_UNIX_TIMESTAMP_SEC
		? parsed
		: null;
}

function parseQueryParam(raw: string | null): string {
	if (!raw) return '';
	return raw.trim().slice(0, 100);
}

function parseEntityParam(raw: string | null, maxLen: number): string {
	if (!raw) return '';
	return raw.trim().slice(0, maxLen);
}

function parseIsoCalendarDate(raw: string): { year: number; month: number; day: number } | null {
	const match = ISO_DATE_RE.exec(raw);
	if (!match) return null;
	const year = Number.parseInt(match[1], 10);
	const month = Number.parseInt(match[2], 10);
	const day = Number.parseInt(match[3], 10);
	if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
		return null;
	}
	const probe = new Date(Date.UTC(year, month - 1, day));
	if (
		probe.getUTCFullYear() !== year ||
		probe.getUTCMonth() !== month - 1 ||
		probe.getUTCDate() !== day
	) {
		return null;
	}
	return { year, month, day };
}

function parseFilterDateParam(
	raw: string | null,
	boundary: 'start' | 'end'
): { date: Date; inputValue: string; rawParam: string } | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;

	const iso = parseIsoCalendarDate(trimmed);
	if (iso) {
		const ms =
			boundary === 'start'
				? Date.UTC(iso.year, iso.month - 1, iso.day, 0, 0, 0, 0)
				: Date.UTC(iso.year, iso.month - 1, iso.day, 23, 59, 59, 999);
		return { date: new Date(ms), inputValue: trimmed, rawParam: trimmed };
	}

	if (/^\d+$/.test(trimmed)) {
		const sec = Number.parseInt(trimmed, 10);
		if (Number.isSafeInteger(sec) && sec > 0 && sec <= MAX_UNIX_TIMESTAMP_SEC) {
			const date = new Date(sec * 1000);
			return {
				date,
				inputValue: date.toISOString().slice(0, 10),
				rawParam: trimmed
			};
		}
	}

	return null;
}

function parseJumpDateToMaxTs(raw: string | null): number | null {
	if (!raw) return null;
	const iso = parseIsoCalendarDate(raw.trim());
	if (!iso) return null;
	return Math.floor(Date.UTC(iso.year, iso.month - 1, iso.day + 1, 0, 0, 0, 0) / 1000);
}

async function verifyProfileOwner(identifier: string, locals: App.Locals) {
	if (!locals.user) {
		return {
			ok: false as const,
			status: 401 as const,
			error: 'You must be signed in to manage your listening history.'
		};
	}

	const lowerIdentifier = identifier.trim().toLowerCase();
	const [row] = await db
		.select({ actorId: localAccounts.actorId })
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
			error: 'You can only manage spins on your own profile.'
		};
	}

	return { ok: true as const, actorId: row.actorId };
}

export async function _loadProfilePageData(args: {
	identifier: string;
	url: URL;
	locals: App.Locals;
}) {
	const { identifier, url, locals } = args;
	const lowerIdentifier = identifier.trim().toLowerCase();
	const [row] = await db
		.select({
			actorId: actors.id,
			username: localAccounts.username,
			instanceDomain: localAccounts.instanceDomain,
			mastodonActorUri: localAccounts.mastodonActorUri,
			handle: actors.handle,
			displayName: actors.displayName,
			summary: actors.summary,
			avatarUrl: actors.avatarUrl,
			featuredItemJson: actors.featuredItemJson,
			movedToUri: actors.movedToUri,
			uri: actors.uri
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(sql`lower(${localAccounts.username}) = ${lowerIdentifier}`)
		.limit(1);

	if (!row) {
		error(404, 'Listener not found');
	}

	const period = parseStatsPeriod(url.searchParams.get('period'));
	const rawMaxTs = parseCursorParam(url.searchParams.get('max_ts'));
	const jumpDateMaxTs =
		rawMaxTs === null ? parseJumpDateToMaxTs(url.searchParams.get('jump_date')) : null;
	const maxTs = rawMaxTs ?? jumpDateMaxTs;
	const minTs = parseCursorParam(url.searchParams.get('min_ts'));
	const query = parseQueryParam(url.searchParams.get('q'));
	const artist = parseEntityParam(url.searchParams.get('artist'), 300);
	const release = parseEntityParam(url.searchParams.get('release'), 100);
	const track = parseEntityParam(url.searchParams.get('track'), 300);
	const fromParsed = parseFilterDateParam(url.searchParams.get('from'), 'start');
	const toParsed = parseFilterDateParam(url.searchParams.get('to'), 'end');
	const jumpOldest = url.searchParams.get('jump') === 'oldest' && maxTs === null && minTs === null;

	const isOwner = locals.user?.actor.id === row.actorId;
	const viewerFollow =
		locals.user && !isOwner ? await getViewerFollowStatus(locals.user.actor.id, row.actorId) : null;
	const canViewFollowersOnly = isOwner || viewerFollow?.state === 'accepted';
	const allowedVisibilities: ScrobbleVisibility[] = canViewFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const [stats, milestones, rotation, recentLikes, calendarMonths] = await Promise.all([
		getProfileStats(row.actorId, period, {
			includeFollowersOnly: canViewFollowersOnly,
			maxTs,
			minTs,
			query: query || null,
			artist: artist || null,
			releaseId: release || null,
			trackKey: track || null,
			fromDate: fromParsed?.date ?? null,
			toDate: toParsed?.date ?? null,
			jumpOldest
		}),
		getActorMilestonesAndStreaks(row.actorId, canViewFollowersOnly),
		getRotationCrate(row.actorId),
		getActorLikes(row.actorId, {
			limit: 5,
			offset: 0,
			includeFollowersOnly: canViewFollowersOnly
		}),
		getActorCalendarMonths(row.actorId, canViewFollowersOnly)
	]);

	let releaseLabel: string | null = null;
	if (release) {
		const matched = stats.recentScrobbles.find((s) => s.releaseId === release && s.albumName);
		if (matched) {
			releaseLabel = `${matched.albumName} — ${matched.artistName}`;
		} else {
			const [visibleRelease] = await db
				.select({
					albumName: releases.albumName,
					artistName: releases.artistName
				})
				.from(scrobbles)
				.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(
					and(
						eq(scrobbles.actorId, row.actorId),
						inArray(scrobbles.visibility, allowedVisibilities),
						eq(scrobbles.releaseId, release)
					)
				)
				.limit(1);
			if (visibleRelease) {
				releaseLabel = `${visibleRelease.albumName} — ${visibleRelease.artistName}`;
			}
		}
	}

	let trackLabel: string | null = null;
	if (track) {
		const matched = stats.recentScrobbles.find((s) => s.normalizedTrackKey === track);
		if (matched) {
			trackLabel = `${matched.trackName} — ${matched.artistName}`;
		} else {
			const [visibleTrack] = await db
				.select({
					trackName: scrobbles.trackName,
					artistName: scrobbles.artistName
				})
				.from(scrobbles)
				.where(
					and(
						eq(scrobbles.actorId, row.actorId),
						inArray(scrobbles.visibility, allowedVisibilities),
						eq(scrobbles.normalizedTrackKey, track)
					)
				)
				.limit(1);
			if (visibleTrack) {
				trackLabel = `${visibleTrack.trackName} — ${visibleTrack.artistName}`;
			}
		}
	}

	let tasteWithViewer = null;
	if (locals.user && !isOwner) {
		tasteWithViewer = await computeTasteCompatibility(locals.user.actor.id, row.actorId, {
			period: '30d',
			includeFollowersOnlyA: true,
			includeFollowersOnlyB: canViewFollowersOnly
		});
	}

	let featured: FeaturedPin | null = null;
	if (row.featuredItemJson) {
		try {
			const parsed = JSON.parse(row.featuredItemJson) as Partial<FeaturedPin> | null;
			if (
				parsed &&
				(parsed.type === 'album' || parsed.type === 'track' || parsed.type === 'artist') &&
				typeof parsed.title === 'string' &&
				parsed.title.trim()
			) {
				featured = {
					type: parsed.type,
					title: parsed.title,
					...(typeof parsed.subtitle === 'string' && parsed.subtitle
						? { subtitle: parsed.subtitle }
						: {}),
					...(typeof parsed.url === 'string' && parsed.url ? { url: parsed.url } : {})
				};
			}
		} catch {
			featured = null;
		}
	}

	const rawActiveObsession = getActiveObsessionForViewer(row.actorId, canViewFollowersOnly);
	const [activeObsession = null] = rawActiveObsession
		? await attachObsessionCovers(row.actorId, [rawActiveObsession], {
				includeFollowersOnly: canViewFollowersOnly
			})
		: [];

	const publicOrigin = getPublicOrigin(url.origin);

	const jumpDateValue =
		maxTs !== null && maxTs > 0 ? new Date((maxTs - 1) * 1000).toISOString().slice(0, 10) : '';

	return {
		profile: {
			actorId: row.actorId,
			username: row.username,
			instanceDomain: row.instanceDomain,
			mastodonActorUri: row.mastodonActorUri,
			handle: row.handle,
			displayName: row.displayName,
			summary: row.summary,
			avatarUrl: row.avatarUrl,
			movedToUri: row.movedToUri,
			uri: row.uri
		},
		publicOrigin,
		featured,
		activeObsession,
		milestones,
		rotation,
		recentLikes,
		calendarMonths,
		tasteWithViewer,
		viewerUsername: locals.user?.account.username ?? null,
		viewerFollow,
		period,
		isOwner,
		defaultVisibility: isOwner
			? (parseVisibility(locals.user?.account.defaultVisibility) ?? 'public')
			: null,
		filters: {
			q: query,
			from: fromParsed?.inputValue ?? '',
			to: toParsed?.inputValue ?? '',
			fromParam: fromParsed?.rawParam ?? null,
			toParam: toParsed?.rawParam ?? null,
			artist,
			release,
			releaseLabel,
			track,
			trackLabel,
			jump: jumpOldest ? ('oldest' as const) : null,
			jumpDate: jumpDateValue,
			hasActiveFilters: Boolean(query || fromParsed || toParsed || artist || release || track)
		},
		stats
	};
}

export async function _deleteScrobbleAction(args: {
	identifier: string;
	request: Request;
	locals: App.Locals;
}) {
	const auth = await verifyProfileOwner(args.identifier, args.locals);
	if (!auth.ok) {
		return fail(auth.status, { action: 'deleteScrobble' as const, error: auth.error });
	}

	const formData = await args.request.formData();
	const scrobbleId = formStr(formData, 'scrobbleId');
	if (!scrobbleId) {
		return fail(400, { action: 'deleteScrobble' as const, error: 'Missing scrobble ID.' });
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
		return fail(404, { action: 'deleteScrobble' as const, error: 'Scrobble not found.' });
	}

	if (target.actorId !== auth.actorId) {
		return fail(403, {
			action: 'deleteScrobble' as const,
			error: 'You can only delete your own scrobbles.'
		});
	}

	await deleteLbListen({
		actorId: auth.actorId,
		recordingMsid: target.id
	});

	return {
		action: 'deleteScrobble' as const,
		ok: true as const,
		scrobbleId: target.id,
		trackName: target.trackName
	};
}

export async function _toggleLoveAction(args: {
	identifier: string;
	request: Request;
	locals: App.Locals;
}) {
	const auth = await verifyProfileOwner(args.identifier, args.locals);
	if (!auth.ok) {
		return fail(auth.status, { action: 'toggleLove' as const, error: auth.error });
	}

	const formData = await args.request.formData();
	const scrobbleId = formStr(formData, 'scrobbleId');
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
		return fail(404, { action: 'toggleLove' as const, error: 'Scrobble not found.' });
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

export async function _editScrobbleAction(args: {
	identifier: string;
	request: Request;
	locals: App.Locals;
}) {
	const auth = await verifyProfileOwner(args.identifier, args.locals);
	if (!auth.ok) {
		return fail(auth.status, { action: 'editScrobble' as const, error: auth.error });
	}

	const formData = await args.request.formData();
	const scrobbleId = formStr(formData, 'scrobbleId');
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
			error: 'Scrobble not found.',
			scrobbleId
		});
	}

	if (result.status === 'forbidden') {
		return fail(403, {
			action: 'editScrobble' as const,
			error: 'You can only edit your own scrobbles.',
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

export async function _addScrobbleAction(args: {
	identifier: string;
	request: Request;
	locals: App.Locals;
}) {
	const auth = await verifyProfileOwner(args.identifier, args.locals);
	if (!auth.ok) {
		return fail(auth.status, { action: 'addScrobble' as const, error: auth.error });
	}

	const formData = await args.request.formData();
	const artistName = formStr(formData, 'artistName');
	const trackName = formStr(formData, 'trackName');
	const albumName = formStr(formData, 'albumName');
	const rawTimestampMode = formStr(formData, 'timestampMode');
	const timestampMode = rawTimestampMode || 'now';
	const listenedAtRaw = formStr(formData, 'listenedAt');
	const tzOffsetRaw = formStr(formData, 'tzOffsetMinutes');
	const rawVisibility = formStr(formData, 'visibility');
	const defaultVisibility: ScrobbleVisibility =
		parseVisibility(args.locals.user?.account.defaultVisibility) ?? 'public';

	const values = {
		artistName,
		trackName,
		albumName,
		timestampMode: timestampMode === 'custom' ? ('custom' as const) : ('now' as const),
		listenedAt: listenedAtRaw,
		visibility: parseVisibility(rawVisibility) ?? defaultVisibility
	};

	if (!artistName) {
		return fail(400, {
			action: 'addScrobble' as const,
			error: 'Artist name is required.',
			values
		});
	}

	if (!trackName) {
		return fail(400, {
			action: 'addScrobble' as const,
			error: 'Track name is required.',
			values
		});
	}

	if (artistName.length > MAX_SCROBBLE_FIELD_LEN) {
		return fail(400, {
			action: 'addScrobble' as const,
			error: `Artist name must be ${MAX_SCROBBLE_FIELD_LEN} characters or fewer.`,
			values
		});
	}

	if (trackName.length > MAX_SCROBBLE_FIELD_LEN) {
		return fail(400, {
			action: 'addScrobble' as const,
			error: `Track name must be ${MAX_SCROBBLE_FIELD_LEN} characters or fewer.`,
			values
		});
	}

	if (albumName.length > MAX_SCROBBLE_FIELD_LEN) {
		return fail(400, {
			action: 'addScrobble' as const,
			error: `Album name must be ${MAX_SCROBBLE_FIELD_LEN} characters or fewer.`,
			values
		});
	}

	if (timestampMode !== 'now' && timestampMode !== 'custom') {
		return fail(400, {
			action: 'addScrobble' as const,
			error: 'Invalid timestamp mode.',
			values
		});
	}

	let visibility: ScrobbleVisibility = defaultVisibility;
	if (rawVisibility) {
		const parsedVis = parseVisibility(rawVisibility);
		if (!parsedVis) {
			return fail(400, {
				action: 'addScrobble' as const,
				error: 'Invalid visibility option.',
				values
			});
		}
		visibility = parsedVis;
	}

	let listenedAt = new Date();
	if (timestampMode === 'custom') {
		if (!listenedAtRaw) {
			return fail(400, {
				action: 'addScrobble' as const,
				error: 'Please choose a date and time for your spin.',
				values
			});
		}
		const parsedDate = parseManualListenedAt(listenedAtRaw, tzOffsetRaw);
		if (!parsedDate) {
			return fail(400, {
				action: 'addScrobble' as const,
				error: 'Please enter a valid date and time.',
				values
			});
		}
		if (parsedDate.getTime() > Date.now() + MAX_FUTURE_SKEW_MS) {
			return fail(400, {
				action: 'addScrobble' as const,
				error: 'Timestamp cannot be more than 5 minutes in the future.',
				values
			});
		}
		listenedAt = parsedDate;
	}

	const result = await recordScrobble(auth.actorId, {
		artistName,
		trackName,
		albumName: albumName || undefined,
		listenedAt,
		source: 'manual',
		visibility
	});

	if (result.status === 'duplicate') {
		return fail(409, {
			action: 'addScrobble' as const,
			duplicate: true as const,
			error: 'This track was already logged within the last 2 minutes.',
			values
		});
	}

	return {
		action: 'addScrobble' as const,
		ok: true as const,
		scrobbleId: result.scrobbleId,
		artistName,
		trackName,
		albumName
	};
}

const MAX_TRACK_DURATION_MS = 24 * 60 * 60 * 1000;

function parseOptionalString(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

function parseOptionalDurationMs(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
	return Math.min(MAX_TRACK_DURATION_MS, Math.round(value));
}

function parseOptionalArtistMbids(
	value: unknown,
	fallbackArtistName: string
): ArtistMbidCredit[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out: ArtistMbidCredit[] = [];
	const seen = new Set<string>();
	for (const entry of value.slice(0, 20)) {
		if (typeof entry === 'string') {
			const clean = normalizeMbid(entry);
			if (clean && !seen.has(clean)) {
				seen.add(clean);
				out.push({ name: fallbackArtistName, mbid: clean });
			}
			continue;
		}
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
		const rec = entry as Record<string, unknown>;
		const name = parseOptionalString(rec.name).slice(0, MAX_SCROBBLE_FIELD_LEN);
		if (!name) continue;
		const cleanMbid = normalizeMbid(parseOptionalString(rec.mbid));
		const dedupKey = `${name.toLowerCase()}::${cleanMbid ?? ''}`;
		if (seen.has(dedupKey)) continue;
		seen.add(dedupKey);
		out.push({ name, mbid: cleanMbid });
	}
	return out.length > 0 ? out : undefined;
}

export async function _addAlbumScrobblesAction(args: {
	identifier: string;
	request: Request;
	locals: App.Locals;
}) {
	const auth = await verifyProfileOwner(args.identifier, args.locals);
	if (!auth.ok) {
		return fail(auth.status, { action: 'addAlbumScrobbles' as const, error: auth.error });
	}

	const formData = await args.request.formData();
	const rawTracks = formStr(formData, 'tracks');
	const topAlbumName = formStr(formData, 'albumName');
	const topAlbumArtist = formStr(formData, 'albumArtist');
	const topReleaseMbid = normalizeMbid(formStr(formData, 'releaseMbid'));
	const rawVisibility = formStr(formData, 'visibility');
	const tzOffsetRaw = formStr(formData, 'tzOffsetMinutes');
	const defaultVisibility: ScrobbleVisibility =
		parseVisibility(args.locals.user?.account.defaultVisibility) ?? 'public';

	if (topAlbumName.length > MAX_SCROBBLE_FIELD_LEN) {
		return fail(400, {
			action: 'addAlbumScrobbles' as const,
			error: `Album name must be ${MAX_SCROBBLE_FIELD_LEN} characters or fewer.`
		});
	}

	if (topAlbumArtist.length > MAX_SCROBBLE_FIELD_LEN) {
		return fail(400, {
			action: 'addAlbumScrobbles' as const,
			error: `Album artist must be ${MAX_SCROBBLE_FIELD_LEN} characters or fewer.`
		});
	}

	let visibility: ScrobbleVisibility = defaultVisibility;
	if (rawVisibility) {
		const parsedVis = parseVisibility(rawVisibility);
		if (!parsedVis) {
			return fail(400, {
				action: 'addAlbumScrobbles' as const,
				error: 'Invalid visibility option.'
			});
		}
		visibility = parsedVis;
	}

	if (!rawTracks) {
		return fail(400, {
			action: 'addAlbumScrobbles' as const,
			error: 'Select at least one track to log.'
		});
	}

	if (rawTracks.length > 256_000) {
		return fail(400, {
			action: 'addAlbumScrobbles' as const,
			error: 'Album batch payload is too large.'
		});
	}

	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(rawTracks);
	} catch {
		return fail(400, {
			action: 'addAlbumScrobbles' as const,
			error: 'Invalid track payload.'
		});
	}

	if (!Array.isArray(parsedJson) || parsedJson.length === 0) {
		return fail(400, {
			action: 'addAlbumScrobbles' as const,
			error: 'Select at least one track to log.'
		});
	}

	const trackItems: unknown[] = parsedJson;

	if (trackItems.length > MAX_ALBUM_BATCH_TRACKS) {
		return fail(400, {
			action: 'addAlbumScrobbles' as const,
			error: `You can log up to ${MAX_ALBUM_BATCH_TRACKS} tracks at a time.`
		});
	}

	const nowMs = Date.now();
	const maxAllowedMs = nowMs + MAX_FUTURE_SKEW_MS;
	const scrobbleInputs: ScrobbleInput[] = [];

	for (let i = 0; i < trackItems.length; i += 1) {
		const item = trackItems[i];
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			return fail(400, {
				action: 'addAlbumScrobbles' as const,
				error: `Track #${i + 1} is invalid.`
			});
		}
		const rec = item as Record<string, unknown>;
		const trackName = parseOptionalString(rec.trackName);
		const artistName = parseOptionalString(rec.artistName) || topAlbumArtist;
		const albumName = parseOptionalString(rec.albumName) || topAlbumName;
		const albumArtist = parseOptionalString(rec.albumArtist) || topAlbumArtist;

		if (!trackName || !artistName) {
			return fail(400, {
				action: 'addAlbumScrobbles' as const,
				error: `Track #${i + 1} is missing a track title or artist name.`
			});
		}

		if (
			trackName.length > MAX_SCROBBLE_FIELD_LEN ||
			artistName.length > MAX_SCROBBLE_FIELD_LEN ||
			albumName.length > MAX_SCROBBLE_FIELD_LEN ||
			albumArtist.length > MAX_SCROBBLE_FIELD_LEN
		) {
			return fail(400, {
				action: 'addAlbumScrobbles' as const,
				error: `Track #${i + 1} exceeds the ${MAX_SCROBBLE_FIELD_LEN}-character field limit.`
			});
		}

		let listenedAt: Date | null = null;
		if (typeof rec.listenedAtMs === 'number' && Number.isFinite(rec.listenedAtMs)) {
			if (rec.listenedAtMs >= 0) {
				listenedAt = new Date(Math.round(rec.listenedAtMs));
			}
		} else if (typeof rec.listenedAt === 'string' && rec.listenedAt.trim()) {
			listenedAt = parseManualListenedAt(rec.listenedAt, tzOffsetRaw);
		}

		if (!listenedAt || Number.isNaN(listenedAt.getTime()) || listenedAt.getTime() < 0) {
			return fail(400, {
				action: 'addAlbumScrobbles' as const,
				error: `Track #${i + 1} has an invalid listen timestamp.`
			});
		}

		if (listenedAt.getTime() > maxAllowedMs) {
			return fail(400, {
				action: 'addAlbumScrobbles' as const,
				error:
					'One or more track timestamps are more than 5 minutes in the future. Choose an earlier time or switch to "Finished now".'
			});
		}

		const releaseMbid =
			normalizeMbid(parseOptionalString(rec.releaseMbid)) ?? topReleaseMbid ?? undefined;
		const recordingMbid = normalizeMbid(parseOptionalString(rec.recordingMbid)) ?? undefined;
		const trackMbId = normalizeMbid(parseOptionalString(rec.trackMbId)) ?? undefined;
		const artistMbids = parseOptionalArtistMbids(rec.artistMbids, artistName);
		const isrc = normalizeIsrc(parseOptionalString(rec.isrc)) ?? undefined;
		const durationMs = parseOptionalDurationMs(rec.durationMs);

		const ageMs = nowMs - listenedAt.getTime();
		scrobbleInputs.push({
			artistName,
			trackName,
			albumName: albumName || undefined,
			albumArtist: albumArtist || undefined,
			listenedAt,
			durationMs,
			releaseMbid,
			recordingMbid,
			trackMbId,
			artistMbids,
			isrc,
			source: 'manual',
			visibility,
			skipFederation: ageMs > 2 * 60 * 60 * 1000,
			skipStream: ageMs > 15 * 60 * 1000
		});
	}

	const batchResult = await recordScrobblesBatch(auth.actorId, scrobbleInputs);

	return {
		action: 'addAlbumScrobbles' as const,
		ok: true as const,
		recorded: batchResult.recorded,
		duplicates: batchResult.duplicates,
		albumName: topAlbumName
	};
}

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadProfilePageData({ identifier: params.identifier, url, locals });

export const actions: Actions = {
	addScrobble: ({ params, request, locals }) =>
		_addScrobbleAction({ identifier: params.identifier, request, locals }),
	addAlbumScrobbles: ({ params, request, locals }) =>
		_addAlbumScrobblesAction({ identifier: params.identifier, request, locals }),
	deleteScrobble: ({ params, request, locals }) =>
		_deleteScrobbleAction({ identifier: params.identifier, request, locals }),
	editScrobble: ({ params, request, locals }) =>
		_editScrobbleAction({ identifier: params.identifier, request, locals }),
	toggleLove: ({ params, request, locals }) =>
		_toggleLoveAction({ identifier: params.identifier, request, locals })
};
