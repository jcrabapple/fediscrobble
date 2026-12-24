import { error, fail } from '@sveltejs/kit';
import { eq, sql } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts, scrobbles } from '#lib/server/db/schema';
import type { FeaturedPin } from '#lib/server/federation';
import { getPublicOrigin } from '#lib/server/federation';
import { deleteLbListen, getActorLikes, recordLbFeedback } from '#lib/server/listenbrainz';
import { getProfileStats, type StatsPeriod } from '#lib/server/scrobble';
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

function parseCursorParam(raw: string | null): number | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const parsed = Number.parseInt(trimmed, 10);
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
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

	const rawPeriod = url.searchParams.get('period');
	const period: StatsPeriod = rawPeriod === '30d' || rawPeriod === 'all' ? rawPeriod : '7d';
	const maxTs = parseCursorParam(url.searchParams.get('max_ts'));
	const minTs = parseCursorParam(url.searchParams.get('min_ts'));

	const isOwner = locals.user?.actor.id === row.actorId;
	const viewerFollow =
		locals.user && !isOwner ? await getViewerFollowStatus(locals.user.actor.id, row.actorId) : null;
	const canViewFollowersOnly = isOwner || viewerFollow?.state === 'accepted';

	const [stats, milestones, rotation, recentLikes] = await Promise.all([
		getProfileStats(row.actorId, period, {
			includeFollowersOnly: canViewFollowersOnly,
			maxTs,
			minTs
		}),
		getActorMilestonesAndStreaks(row.actorId, canViewFollowersOnly),
		getRotationCrate(row.actorId),
		getActorLikes(row.actorId, {
			limit: 5,
			offset: 0,
			includeFollowersOnly: canViewFollowersOnly
		})
	]);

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
			featured = JSON.parse(row.featuredItemJson) as FeaturedPin;
		} catch {
			featured = null;
		}
	}

	const publicOrigin = getPublicOrigin(url.origin);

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
		milestones,
		rotation,
		recentLikes,
		tasteWithViewer,
		viewerUsername: locals.user?.account.username ?? null,
		viewerFollow,
		period,
		isOwner,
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

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadProfilePageData({ identifier: params.identifier, url, locals });

export const actions: Actions = {
	deleteScrobble: ({ params, request, locals }) =>
		_deleteScrobbleAction({ identifier: params.identifier, request, locals }),
	toggleLove: ({ params, request, locals }) =>
		_toggleLoveAction({ identifier: params.identifier, request, locals })
};
