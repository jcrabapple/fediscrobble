import { error, fail } from '@sveltejs/kit';
import { and, eq, or, sql } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts, trackFeedback } from '#lib/server/db/schema';
import { getActorLikes, recordLbFeedback } from '#lib/server/listenbrainz';
import { isAcceptedFollower } from '#lib/server/social';

const PAGE_SIZE = 25;

export async function _loadLikesPageData({
	identifier,
	url,
	locals
}: {
	identifier: string;
	url: URL;
	locals: App.Locals;
}) {
	const lowerId = identifier.trim().toLowerCase();
	const [row] = await db
		.select({
			actorId: actors.id,
			username: localAccounts.username,
			handle: actors.handle,
			displayName: actors.displayName,
			avatarUrl: actors.avatarUrl
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(sql`lower(${localAccounts.username}) = ${lowerId}`)
		.limit(1);

	if (!row) {
		error(404, 'Listener not found');
	}

	const isOwner = locals.user?.actor.id === row.actorId;
	const canViewFollowersOnly =
		isOwner || (await isAcceptedFollower(locals.user?.actor.id, row.actorId));

	const rawPage = Number.parseInt(url.searchParams.get('page') ?? '1', 10);
	const requestedPage = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

	const firstPass = await getActorLikes(row.actorId, {
		limit: PAGE_SIZE,
		offset: (requestedPage - 1) * PAGE_SIZE,
		includeFollowersOnly: canViewFollowersOnly
	});
	const totalPages = Math.max(1, Math.ceil(firstPass.totalCount / PAGE_SIZE));
	const page = Math.min(requestedPage, totalPages);

	const likes =
		page === requestedPage
			? firstPass
			: await getActorLikes(row.actorId, {
					limit: PAGE_SIZE,
					offset: (page - 1) * PAGE_SIZE,
					includeFollowersOnly: canViewFollowersOnly
				});

	return {
		profile: row,
		isOwner,
		items: likes.items,
		totalCount: likes.totalCount,
		page,
		totalPages,
		pageSize: PAGE_SIZE
	};
}

export async function _unlikeTrackAction({
	identifier,
	request,
	locals
}: {
	identifier: string;
	request: Request;
	locals: App.Locals;
}) {
	if (!locals.user) {
		return fail(401, {
			action: 'unlike' as const,
			error: 'You must be signed in to manage liked tracks.'
		});
	}

	const lowerId = identifier.trim().toLowerCase();
	const [row] = await db
		.select({ actorId: localAccounts.actorId })
		.from(localAccounts)
		.where(sql`lower(${localAccounts.username}) = ${lowerId}`)
		.limit(1);

	if (!row) {
		return fail(404, { action: 'unlike' as const, error: 'Listener not found.' });
	}

	if (locals.user.actor.id !== row.actorId) {
		return fail(403, {
			action: 'unlike' as const,
			error: 'You can only manage your own liked tracks.'
		});
	}

	const formData = await request.formData();
	const rawTrackKey = formData.get('normalizedTrackKey');
	const rawMsid = formData.get('recordingMsid');
	const normalizedTrackKey = typeof rawTrackKey === 'string' ? rawTrackKey.trim() : '';
	const recordingMsid = typeof rawMsid === 'string' ? rawMsid.trim() : '';

	if (!normalizedTrackKey && !recordingMsid) {
		return fail(400, { action: 'unlike' as const, error: 'Missing track identifier.' });
	}

	const matchers = [];
	if (normalizedTrackKey) {
		matchers.push(eq(trackFeedback.normalizedTrackKey, normalizedTrackKey));
	}
	if (recordingMsid) {
		matchers.push(eq(trackFeedback.recordingMsid, recordingMsid));
	}

	const [existing] = await db
		.select({
			normalizedTrackKey: trackFeedback.normalizedTrackKey,
			recordingMsid: trackFeedback.recordingMsid,
			recordingMbid: trackFeedback.recordingMbid,
			trackName: trackFeedback.trackName
		})
		.from(trackFeedback)
		.where(and(eq(trackFeedback.actorId, row.actorId), or(...matchers)))
		.limit(1);

	if (!existing) {
		if (recordingMsid) {
			const [otherOwnerRow] = await db
				.select({ actorId: trackFeedback.actorId })
				.from(trackFeedback)
				.where(eq(trackFeedback.recordingMsid, recordingMsid))
				.limit(1);
			if (otherOwnerRow && otherOwnerRow.actorId !== row.actorId) {
				return fail(403, {
					action: 'unlike' as const,
					error: 'You can only unlike your own tracks.'
				});
			}
		}
		return fail(404, { action: 'unlike' as const, error: 'Liked track not found.' });
	}

	await recordLbFeedback({
		actorId: row.actorId,
		recordingMbid: existing.recordingMbid ?? null,
		recordingMsid: existing.recordingMsid,
		score: 0
	});

	return {
		action: 'unlike' as const,
		ok: true as const,
		normalizedTrackKey: existing.normalizedTrackKey,
		trackName: existing.trackName
	};
}

export const load: PageServerLoad = async ({ params, url, locals }) =>
	_loadLikesPageData({ identifier: params.identifier, url, locals });

export const actions: Actions = {
	unlike: ({ params, request, locals }) =>
		_unlikeTrackAction({ identifier: params.identifier, request, locals })
};
