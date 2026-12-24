import { beforeAll, describe, expect, it, vi } from 'vitest';
import { isActionFailure } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { db } from '#lib/server/db';
import { actors, localAccounts, scrobbles, trackFeedback } from '#lib/server/db/schema';
import { recordScrobble } from '#lib/server/scrobble';
import { _loadProfilePageData, actions as usersProfileActions } from './+page.server';
import { actions as shortProfileActions } from '../../@[identifier]/+page.server';
import { _loadLikesPageData, actions as usersLikesActions } from './likes/+page.server';
import { actions as shortLikesActions } from '../../@[identifier]/likes/+page.server';

let ownerActorId: string;
let otherActorId: string;
let ownerLocals: App.Locals;
let otherLocals: App.Locals;
const anonLocals = { user: null } as unknown as App.Locals;

function makeFormRequest(
	fields: Record<string, string>,
	url = 'https://fediscrobble.app/users/webowner'
) {
	const body = new URLSearchParams(fields);
	return new Request(url, {
		method: 'POST',
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			origin: 'https://fediscrobble.app'
		},
		body
	});
}

beforeAll(async () => {
	const [ownerActor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/webowner',
			handle: '@webowner@fediscrobble.app',
			displayName: 'Web Owner',
			isLocal: true
		})
		.returning();
	ownerActorId = ownerActor.id;

	const [ownerAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: ownerActorId,
			username: 'webowner',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@webowner',
			accessToken: 'dummy-owner'
		})
		.returning();

	ownerLocals = {
		user: { actor: ownerActor, account: ownerAccount }
	};

	const [otherActor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/webother',
			handle: '@webother@fediscrobble.app',
			displayName: 'Web Other',
			isLocal: true
		})
		.returning();
	otherActorId = otherActor.id;

	const [otherAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: otherActorId,
			username: 'webother',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@webother',
			accessToken: 'dummy-other'
		})
		.returning();

	otherLocals = {
		user: { actor: otherActor, account: otherAccount }
	};
});

describe('Recent Spins URL cursor pagination', () => {
	const baseSec = 1_750_000_000;
	const recordedIds: string[] = [];

	beforeAll(async () => {
		for (let i = 0; i < 60; i += 1) {
			const res = await recordScrobble(ownerActorId, {
				artistName: `Artist ${i}`,
				trackName: `Track ${String(i).padStart(2, '0')}`,
				albumName: 'Cursor Album',
				listenedAt: new Date((baseSec + i * 60) * 1000),
				skipFederation: true,
				skipStream: true
			});
			expect(res.status).toBe('recorded');
			recordedIds.push(res.scrobbleId!);
		}
	});

	it('paginates Older and Newer across 60 plays with zero skips or duplicates and preserves period', async () => {
		const page1 = await _loadProfilePageData({
			identifier: 'webowner',
			url: new URL('https://fediscrobble.app/users/webowner?period=30d'),
			locals: ownerLocals
		});
		expect(page1.period).toBe('30d');
		expect(page1.stats.totalScrobbles).toBe(60);
		expect(page1.stats.recentScrobbles).toHaveLength(25);
		expect(page1.stats.recentScrobbles[0].trackName).toBe('Track 59');
		expect(page1.stats.recentScrobbles[24].trackName).toBe('Track 35');
		expect(page1.stats.recentPagination.hasNewer).toBe(false);
		expect(page1.stats.recentPagination.hasOlder).toBe(true);
		expect(page1.stats.recentPagination.isCursorActive).toBe(false);
		expect(page1.stats.recentPagination.olderCursor).toBe(baseSec + 35 * 60);

		const page2 = await _loadProfilePageData({
			identifier: 'webowner',
			url: new URL(
				`https://fediscrobble.app/users/webowner?period=30d&max_ts=${page1.stats.recentPagination.olderCursor}`
			),
			locals: ownerLocals
		});
		expect(page2.period).toBe('30d');
		expect(page2.stats.recentScrobbles).toHaveLength(25);
		expect(page2.stats.recentScrobbles[0].trackName).toBe('Track 34');
		expect(page2.stats.recentScrobbles[24].trackName).toBe('Track 10');
		expect(page2.stats.recentPagination.hasNewer).toBe(true);
		expect(page2.stats.recentPagination.hasOlder).toBe(true);
		expect(page2.stats.recentPagination.isCursorActive).toBe(true);

		const page3 = await _loadProfilePageData({
			identifier: 'webowner',
			url: new URL(
				`https://fediscrobble.app/users/webowner?period=30d&max_ts=${page2.stats.recentPagination.olderCursor}`
			),
			locals: ownerLocals
		});
		expect(page3.stats.recentScrobbles).toHaveLength(10);
		expect(page3.stats.recentScrobbles[0].trackName).toBe('Track 09');
		expect(page3.stats.recentScrobbles[9].trackName).toBe('Track 00');
		expect(page3.stats.recentPagination.hasNewer).toBe(true);
		expect(page3.stats.recentPagination.hasOlder).toBe(false);

		// Verify all 60 IDs seen exactly once across pages 1..3
		const allIds = [
			...page1.stats.recentScrobbles.map((s) => s.id),
			...page2.stats.recentScrobbles.map((s) => s.id),
			...page3.stats.recentScrobbles.map((s) => s.id)
		];
		expect(new Set(allIds).size).toBe(60);

		// Step forward (Newer) from page 3 -> should return exact page 2 in newest-first order
		const backToPage2 = await _loadProfilePageData({
			identifier: 'webowner',
			url: new URL(
				`https://fediscrobble.app/users/webowner?period=30d&min_ts=${page3.stats.recentPagination.newerCursor}`
			),
			locals: ownerLocals
		});
		expect(backToPage2.stats.recentScrobbles.map((s) => s.id)).toEqual(
			page2.stats.recentScrobbles.map((s) => s.id)
		);
		expect(backToPage2.stats.recentPagination.hasNewer).toBe(true);
		expect(backToPage2.stats.recentPagination.hasOlder).toBe(true);

		// Step forward (Newer) from page 2 -> should return exact page 1 with hasNewer = false
		const backToPage1 = await _loadProfilePageData({
			identifier: 'webowner',
			url: new URL(
				`https://fediscrobble.app/users/webowner?period=30d&min_ts=${backToPage2.stats.recentPagination.newerCursor}`
			),
			locals: ownerLocals
		});
		expect(backToPage1.stats.recentScrobbles.map((s) => s.id)).toEqual(
			page1.stats.recentScrobbles.map((s) => s.id)
		);
		expect(backToPage1.stats.recentPagination.hasNewer).toBe(false);
		expect(backToPage1.stats.recentPagination.hasOlder).toBe(true);
	});
});

describe('Profile & Likes session-authenticated form actions', () => {
	let ownerScrobbleId: string;
	let otherScrobbleId: string;

	beforeAll(async () => {
		const ownerRes = await recordScrobble(ownerActorId, {
			artistName: 'Boards of Canada',
			trackName: 'Roygbiv',
			albumName: 'Music Has the Right to Children',
			listenedAt: new Date('2026-12-20T12:00:00Z'),
			skipFederation: true,
			skipStream: true
		});
		ownerScrobbleId = ownerRes.scrobbleId!;

		const otherRes = await recordScrobble(otherActorId, {
			artistName: 'Aphex Twin',
			trackName: 'Xtal',
			albumName: 'Selected Ambient Works 85-92',
			listenedAt: new Date('2026-12-20T12:05:00Z'),
			skipFederation: true,
			skipStream: true
		});
		otherScrobbleId = otherRes.scrobbleId!;
	});

	it('rejects signed-out and non-owner form posts with 401/403 without mutating data', async () => {
		const unauthLove = await usersProfileActions.toggleLove({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ scrobbleId: ownerScrobbleId, score: '1' }),
			locals: anonLocals
		} as Parameters<typeof usersProfileActions.toggleLove>[0]);
		expect(isActionFailure(unauthLove)).toBe(true);
		if (isActionFailure(unauthLove)) expect(unauthLove.status).toBe(401);

		const unauthDelete = await shortProfileActions.deleteScrobble({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ scrobbleId: ownerScrobbleId }),
			locals: anonLocals
		} as Parameters<typeof shortProfileActions.deleteScrobble>[0]);
		expect(isActionFailure(unauthDelete)).toBe(true);
		if (isActionFailure(unauthDelete)) expect(unauthDelete.status).toBe(401);

		const nonOwnerDelete = await usersProfileActions.deleteScrobble({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ scrobbleId: ownerScrobbleId }),
			locals: otherLocals
		} as Parameters<typeof usersProfileActions.deleteScrobble>[0]);
		expect(isActionFailure(nonOwnerDelete)).toBe(true);
		if (isActionFailure(nonOwnerDelete)) expect(nonOwnerDelete.status).toBe(403);

		// Owner targeting another user's scrobble ID on their own profile must return 403
		const crossTargetDelete = await usersProfileActions.deleteScrobble({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ scrobbleId: otherScrobbleId }),
			locals: ownerLocals
		} as Parameters<typeof usersProfileActions.deleteScrobble>[0]);
		expect(isActionFailure(crossTargetDelete)).toBe(true);
		if (isActionFailure(crossTargetDelete)) expect(crossTargetDelete.status).toBe(403);

		const crossTargetLove = await shortProfileActions.toggleLove({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ scrobbleId: otherScrobbleId, score: '1' }),
			locals: ownerLocals
		} as Parameters<typeof shortProfileActions.toggleLove>[0]);
		expect(isActionFailure(crossTargetLove)).toBe(true);
		if (isActionFailure(crossTargetLove)) expect(crossTargetLove.status).toBe(403);

		// Verify DB rows are untouched
		const [ownerRow] = await db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(eq(scrobbles.id, ownerScrobbleId));
		const [otherRow] = await db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(eq(scrobbles.id, otherScrobbleId));
		expect(ownerRow?.id).toBe(ownerScrobbleId);
		expect(otherRow?.id).toBe(otherScrobbleId);
	});

	it('toggles love status across Recent Spins and Likes page and supports Unlike on /@ and /users routes', async () => {
		// Love via /users/[identifier]
		const loveResult = await usersProfileActions.toggleLove({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ scrobbleId: ownerScrobbleId, score: '1' }),
			locals: ownerLocals
		} as Parameters<typeof usersProfileActions.toggleLove>[0]);
		expect(isActionFailure(loveResult)).toBe(false);
		expect(loveResult).toMatchObject({ ok: true, loved: true, scrobbleId: ownerScrobbleId });

		// Verify profile loader reflects isLoved = true
		const profileAfterLove = await _loadProfilePageData({
			identifier: 'webowner',
			url: new URL('https://fediscrobble.app/users/webowner'),
			locals: ownerLocals
		});
		const spinRow = profileAfterLove.stats.recentScrobbles.find((s) => s.id === ownerScrobbleId);
		expect(spinRow?.isLoved).toBe(true);

		// Verify Likes loader returns isOwner and includes the loved track
		const likesOwnerView = await _loadLikesPageData({
			identifier: 'webowner',
			url: new URL('https://fediscrobble.app/users/webowner/likes'),
			locals: ownerLocals
		});
		expect(likesOwnerView.isOwner).toBe(true);
		expect(likesOwnerView.items.some((item) => item.trackName === 'Roygbiv')).toBe(true);

		const likesVisitorView = await _loadLikesPageData({
			identifier: 'webowner',
			url: new URL('https://fediscrobble.app/users/webowner/likes'),
			locals: anonLocals
		});
		expect(likesVisitorView.isOwner).toBe(false);

		const likedItem = likesOwnerView.items.find((item) => item.trackName === 'Roygbiv')!;

		// Signed-out & non-owner unlike must fail with 401/403
		const unauthUnlike = await usersLikesActions.unlike({
			params: { identifier: 'webowner' },
			request: makeFormRequest({
				normalizedTrackKey: likedItem.normalizedTrackKey,
				recordingMsid: likedItem.recordingMsid
			}),
			locals: anonLocals
		} as Parameters<typeof usersLikesActions.unlike>[0]);
		expect(isActionFailure(unauthUnlike)).toBe(true);
		if (isActionFailure(unauthUnlike)) expect(unauthUnlike.status).toBe(401);

		const otherUnlike = await shortLikesActions.unlike({
			params: { identifier: 'webowner' },
			request: makeFormRequest({
				normalizedTrackKey: likedItem.normalizedTrackKey,
				recordingMsid: likedItem.recordingMsid
			}),
			locals: otherLocals
		} as Parameters<typeof shortLikesActions.unlike>[0]);
		expect(isActionFailure(otherUnlike)).toBe(true);
		if (isActionFailure(otherUnlike)) expect(otherUnlike.status).toBe(403);

		// Owner unlikes via /@[identifier]/likes
		const unlikeRes = await shortLikesActions.unlike({
			params: { identifier: 'webowner' },
			request: makeFormRequest({
				normalizedTrackKey: likedItem.normalizedTrackKey,
				recordingMsid: likedItem.recordingMsid
			}),
			locals: ownerLocals
		} as Parameters<typeof shortLikesActions.unlike>[0]);
		expect(isActionFailure(unlikeRes)).toBe(false);
		expect(unlikeRes).toMatchObject({
			ok: true,
			normalizedTrackKey: likedItem.normalizedTrackKey
		});

		const feedbackAfterUnlike = await db
			.select()
			.from(trackFeedback)
			.where(eq(trackFeedback.actorId, ownerActorId));
		expect(
			feedbackAfterUnlike.some((f) => f.normalizedTrackKey === likedItem.normalizedTrackKey)
		).toBe(false);
	});

	it('deletes owned scrobble via /@ route and updates total count while invoking federated cleanup when URIs exist', async () => {
		const fedMod = await import('#lib/server/federation');
		const atMod = await import('#lib/server/atproto');
		const emitDeleteSpy = vi.spyOn(fedMod, 'emitDeleteForScrobble').mockResolvedValue(undefined);
		const atDeleteSpy = vi.spyOn(atMod, 'deleteAtProtoPlayRecord').mockResolvedValue(undefined);

		const beforeProfile = await _loadProfilePageData({
			identifier: 'webowner',
			url: new URL('https://fediscrobble.app/@webowner'),
			locals: ownerLocals
		});
		const countBefore = beforeProfile.stats.totalScrobbles;

		// Attach federated URIs to the scrobble to verify cleanup hooks fire
		await db
			.update(scrobbles)
			.set({
				apActivityUri: `https://fediscrobble.app/users/webowner/listens/${ownerScrobbleId}`,
				atprotoUri: `at://did:plc:testowner/fm.teal.feed.play/${ownerScrobbleId}`
			})
			.where(eq(scrobbles.id, ownerScrobbleId));

		const deleteRes = await shortProfileActions.deleteScrobble({
			params: { identifier: 'webowner' },
			request: makeFormRequest(
				{ scrobbleId: ownerScrobbleId },
				'https://fediscrobble.app/@webowner'
			),
			locals: ownerLocals
		} as Parameters<typeof shortProfileActions.deleteScrobble>[0]);
		expect(isActionFailure(deleteRes)).toBe(false);
		expect(deleteRes).toMatchObject({ ok: true, scrobbleId: ownerScrobbleId });

		const afterProfile = await _loadProfilePageData({
			identifier: 'webowner',
			url: new URL('https://fediscrobble.app/@webowner'),
			locals: ownerLocals
		});
		expect(afterProfile.stats.totalScrobbles).toBe(countBefore - 1);
		expect(afterProfile.stats.recentScrobbles.some((s) => s.id === ownerScrobbleId)).toBe(false);

		expect(emitDeleteSpy).toHaveBeenCalledWith({
			actorId: ownerActorId,
			apActivityUri: `https://fediscrobble.app/users/webowner/listens/${ownerScrobbleId}`,
			visibility: 'public'
		});
		expect(atDeleteSpy).toHaveBeenCalledWith(
			ownerActorId,
			`at://did:plc:testowner/fm.teal.feed.play/${ownerScrobbleId}`
		);

		emitDeleteSpy.mockRestore();
		atDeleteSpy.mockRestore();
	});
});
