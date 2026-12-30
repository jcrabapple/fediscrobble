import { beforeAll, describe, expect, it, vi } from 'vitest';
import { isActionFailure } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { db } from '#lib/server/db';
import {
	actors,
	apFollows,
	editRules,
	localAccounts,
	releases,
	scrobbles,
	trackFeedback
} from '#lib/server/db/schema';
import { escapeLikePattern, getProfileStats, recordScrobble } from '#lib/server/scrobble';
import {
	_addScrobbleAction,
	_loadProfilePageData,
	actions as usersProfileActions
} from './+page.server';
import { actions as shortProfileActions } from '../../@[identifier]/+page.server';
import { _loadLikesPageData, actions as usersLikesActions } from './likes/+page.server';
import { actions as shortLikesActions } from '../../@[identifier]/likes/+page.server';
import { GET as getActorTop } from '../../api/v1/actors/[handle]/top/+server';
import { GET as getProfileCharts } from './charts/+server';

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

describe('Recent Spins search, date range, and jump-to-oldest filters', () => {
	let filterActorId: string;
	let filterOwnerLocals: App.Locals;

	beforeAll(async () => {
		const [actor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/filtertester',
				handle: '@filtertester@fediscrobble.app',
				displayName: 'Filter Tester',
				isLocal: true
			})
			.returning();
		filterActorId = actor.id;

		const [account] = await db
			.insert(localAccounts)
			.values({
				actorId: filterActorId,
				username: 'filtertester',
				instanceDomain: 'mastodon.social',
				mastodonActorUri: 'https://mastodon.social/@filtertester',
				accessToken: 'dummy-filter'
			})
			.returning();

		filterOwnerLocals = {
			user: { actor, account }
		};

		// Seed followers-only earliest spin (2021-01-01) to test visibility isolation on oldestListenAt
		await recordScrobble(filterActorId, {
			artistName: 'Secret Artist',
			trackName: 'Followers Only Early',
			albumName: 'Private Vault',
			visibility: 'followers',
			listenedAt: new Date('2021-01-01T10:00:00Z'),
			skipFederation: true,
			skipStream: true
		});

		// Seed 30 public Radiohead spins across 2024 to test filtered pagination & jump=oldest
		for (let i = 0; i < 30; i += 1) {
			const day = String(i < 15 ? i + 1 : i - 14).padStart(2, '0');
			const month = i < 15 ? '03' : '06';
			await recordScrobble(filterActorId, {
				artistName: 'Radiohead',
				trackName: `RH Track ${String(i).padStart(2, '0')}`,
				albumName: i % 2 === 0 ? 'Kid A' : 'In Rainbows',
				listenedAt: new Date(`2024-${month}-${day}T12:${String(i).padStart(2, '0')}:00Z`),
				skipFederation: true,
				skipStream: true
			});
		}

		// Seed special character / diacritic / album / followers-only tracks
		await recordScrobble(filterActorId, {
			artistName: 'Björk',
			trackName: 'Jóga',
			albumName: 'Homogenic',
			listenedAt: new Date('2023-05-15T15:00:00Z'),
			skipFederation: true,
			skipStream: true
		});

		await recordScrobble(filterActorId, {
			artistName: 'Yard Act',
			trackName: '100% Endurance',
			albumName: 'The Overload',
			listenedAt: new Date('2024-08-10T18:00:00Z'),
			skipFederation: true,
			skipStream: true
		});

		await recordScrobble(filterActorId, {
			artistName: '100 gecs',
			trackName: '1000 gecs intro',
			albumName: '1000 gecs',
			listenedAt: new Date('2024-08-11T18:00:00Z'),
			skipFederation: true,
			skipStream: true
		});

		await recordScrobble(filterActorId, {
			artistName: 'Under_Score',
			trackName: 'back\\slash',
			albumName: 'Special_Chars',
			listenedAt: new Date('2024-08-12T18:00:00Z'),
			skipFederation: true,
			skipStream: true
		});

		await recordScrobble(filterActorId, {
			artistName: 'UnderXScore',
			trackName: 'backXslash',
			albumName: 'SpecialXChars',
			listenedAt: new Date('2024-08-13T18:00:00Z'),
			skipFederation: true,
			skipStream: true
		});

		await recordScrobble(filterActorId, {
			artistName: 'Radiohead',
			trackName: 'Secret Followers Spin',
			albumName: 'OK Computer',
			visibility: 'followers',
			listenedAt: new Date('2024-09-01T12:00:00Z'),
			skipFederation: true,
			skipStream: true
		});
	});

	it('filters by artist, track, album, and diacritic-normalized artist keys', async () => {
		const byAlbum = await getProfileStats(filterActorId, 'all', { query: 'homogenic' });
		expect(byAlbum.recentScrobbles).toHaveLength(1);
		expect(byAlbum.recentScrobbles[0].artistName).toBe('Björk');

		const byNormalizedArtist = await getProfileStats(filterActorId, 'all', { query: 'bjork' });
		expect(byNormalizedArtist.recentScrobbles).toHaveLength(1);
		expect(byNormalizedArtist.recentScrobbles[0].trackName).toBe('Jóga');

		const byTrack = await getProfileStats(filterActorId, 'all', { query: 'RH Track 05' });
		expect(byTrack.recentScrobbles).toHaveLength(1);
		expect(byTrack.recentScrobbles[0].trackName).toBe('RH Track 05');
	});

	it('escapes SQLite LIKE wildcard characters (%, _, \\) literally', async () => {
		expect(escapeLikePattern('100%_\\test')).toBe('100\\%\\_\\\\test');

		const percentRes = await getProfileStats(filterActorId, 'all', { query: '100%' });
		expect(percentRes.recentScrobbles.map((s) => s.trackName)).toEqual(['100% Endurance']);

		const underscoreRes = await getProfileStats(filterActorId, 'all', { query: 'Under_Score' });
		expect(underscoreRes.recentScrobbles.map((s) => s.artistName)).toEqual(['Under_Score']);

		const backslashRes = await getProfileStats(filterActorId, 'all', { query: 'back\\slash' });
		expect(backslashRes.recentScrobbles.map((s) => s.trackName)).toEqual(['back\\slash']);
	});

	it('enforces visibility on filtered queries, bounds, and oldestListenAt', async () => {
		const anonStats = await getProfileStats(filterActorId, 'all', {
			includeFollowersOnly: false,
			query: 'Radiohead'
		});
		expect(anonStats.recentScrobbles.some((s) => s.trackName === 'Secret Followers Spin')).toBe(
			false
		);

		const ownerStats = await getProfileStats(filterActorId, 'all', {
			includeFollowersOnly: true,
			query: 'Radiohead'
		});
		expect(ownerStats.recentScrobbles[0].trackName).toBe('Secret Followers Spin');

		// Anonymous viewer's oldestListenAt must NOT leak the 2021 followers-only spin
		const anonAll = await getProfileStats(filterActorId, 'all', { includeFollowersOnly: false });
		expect(anonAll.recentPagination.oldestListenAt?.toISOString().slice(0, 10)).toBe('2023-05-15');

		const ownerAll = await getProfileStats(filterActorId, 'all', { includeFollowersOnly: true });
		expect(ownerAll.recentPagination.oldestListenAt?.toISOString().slice(0, 10)).toBe('2021-01-01');
	});

	it('supports inclusive from/to ISO dates and Unix timestamps and safely ignores malformed inputs', async () => {
		const isoRange = await _loadProfilePageData({
			identifier: 'filtertester',
			url: new URL(
				'https://fediscrobble.app/users/filtertester?from=2024-08-10&to=2024-08-11&period=30d'
			),
			locals: anonLocals
		});
		expect(isoRange.period).toBe('30d');
		expect(isoRange.filters.from).toBe('2024-08-10');
		expect(isoRange.filters.to).toBe('2024-08-11');
		expect(isoRange.filters.hasActiveFilters).toBe(true);
		expect(isoRange.stats.recentScrobbles.map((s) => s.trackName)).toEqual([
			'1000 gecs intro',
			'100% Endurance'
		]);

		// Unix timestamps
		const fromSec = Math.floor(new Date('2024-08-12T00:00:00Z').getTime() / 1000);
		const toSec = Math.floor(new Date('2024-08-12T23:59:59Z').getTime() / 1000);
		const unixRange = await _loadProfilePageData({
			identifier: 'filtertester',
			url: new URL(`https://fediscrobble.app/@filtertester?from=${fromSec}&to=${toSec}`),
			locals: anonLocals
		});
		expect(unixRange.filters.from).toBe('2024-08-12');
		expect(unixRange.filters.fromParam).toBe(String(fromSec));
		expect(unixRange.stats.recentScrobbles.map((s) => s.trackName)).toEqual(['back\\slash']);

		// Malformed values ignored safely and q bounded to 100 chars
		const longQ = 'a'.repeat(150);
		const malformed = await _loadProfilePageData({
			identifier: 'filtertester',
			url: new URL(
				`https://fediscrobble.app/users/filtertester?from=2024-02-30&to=not-a-date&q=${longQ}`
			),
			locals: anonLocals
		});
		expect(malformed.filters.from).toBe('');
		expect(malformed.filters.to).toBe('');
		expect(malformed.filters.q).toHaveLength(100);
		expect(malformed.stats.recentScrobbles).toHaveLength(0);
	});

	it('supports jump=oldest and filtered cursor pagination across 30 Radiohead spins', async () => {
		const page1 = await _loadProfilePageData({
			identifier: 'filtertester',
			url: new URL('https://fediscrobble.app/users/filtertester?q=Radiohead'),
			locals: anonLocals
		});
		expect(page1.stats.recentScrobbles).toHaveLength(25);
		expect(page1.stats.recentPagination.hasOlder).toBe(true);
		expect(page1.stats.recentPagination.hasNewer).toBe(false);
		expect(page1.stats.recentPagination.isCursorActive).toBe(false);
		expect(page1.stats.recentPagination.oldestListenAt?.toISOString().slice(0, 10)).toBe(
			'2024-03-01'
		);

		// Jump directly to oldest matching spins
		const oldestPage = await _loadProfilePageData({
			identifier: 'filtertester',
			url: new URL('https://fediscrobble.app/@filtertester?q=Radiohead&jump=oldest'),
			locals: anonLocals
		});
		expect(oldestPage.filters.jump).toBe('oldest');
		expect(oldestPage.stats.recentScrobbles).toHaveLength(25);
		// Reversed for display: newest of the oldest 25 first, very oldest last
		expect(oldestPage.stats.recentScrobbles[24].trackName).toBe('RH Track 00');
		expect(oldestPage.stats.recentScrobbles[0].trackName).toBe('RH Track 24');
		expect(oldestPage.stats.recentPagination.hasOlder).toBe(false);
		expect(oldestPage.stats.recentPagination.hasNewer).toBe(true);
		expect(oldestPage.stats.recentPagination.isCursorActive).toBe(true);

		// Stepping Newer from oldest page reaches the remaining 5 newest Radiohead spins
		const newerFromOldest = await _loadProfilePageData({
			identifier: 'filtertester',
			url: new URL(
				`https://fediscrobble.app/@filtertester?q=Radiohead&min_ts=${oldestPage.stats.recentPagination.newerCursor}`
			),
			locals: anonLocals
		});
		expect(newerFromOldest.stats.recentScrobbles).toHaveLength(5);
		expect(newerFromOldest.stats.recentScrobbles[0].trackName).toBe('RH Track 29');
		expect(newerFromOldest.stats.recentScrobbles[4].trackName).toBe('RH Track 25');
		expect(newerFromOldest.stats.recentPagination.hasNewer).toBe(false);
		expect(newerFromOldest.stats.recentPagination.hasOlder).toBe(true);
	});

	it('supports jump_date navigating to spins on or before the end of that day', async () => {
		const jumped = await _loadProfilePageData({
			identifier: 'filtertester',
			url: new URL('https://fediscrobble.app/users/filtertester?jump_date=2024-08-11'),
			locals: filterOwnerLocals
		});
		expect(jumped.filters.jumpDate).toBe('2024-08-11');
		expect(jumped.stats.recentPagination.isCursorActive).toBe(true);
		expect(jumped.stats.recentScrobbles[0].trackName).toBe('1000 gecs intro');
		expect(jumped.stats.recentScrobbles[1].trackName).toBe('100% Endurance');
	});

	it('parses 90d, 180d, and 1y period params with 7d fallback and returns topTracks', async () => {
		for (const period of ['7d', '30d', '90d', '180d', '1y', 'all'] as const) {
			const page = await _loadProfilePageData({
				identifier: 'filtertester',
				url: new URL(`https://fediscrobble.app/users/filtertester?period=${period}`),
				locals: filterOwnerLocals
			});
			expect(page.period).toBe(period);
			expect(Array.isArray(page.stats.topTracks)).toBe(true);
		}

		const fallback = await _loadProfilePageData({
			identifier: 'filtertester',
			url: new URL('https://fediscrobble.app/users/filtertester?period=invalid'),
			locals: filterOwnerLocals
		});
		expect(fallback.period).toBe('7d');

		const allTime = await _loadProfilePageData({
			identifier: 'filtertester',
			url: new URL('https://fediscrobble.app/users/filtertester?period=all'),
			locals: filterOwnerLocals
		});
		expect(allTime.stats.topTracks.length).toBeGreaterThan(0);
		expect(allTime.stats.topTracks[0]).toHaveProperty('trackName');
		expect(allTime.stats.topTracks[0]).toHaveProperty('artistName');
		expect(allTime.stats.topTracks[0]).toHaveProperty('playCount');
	});
});

describe('Inline single-scrobble editScrobble form action', () => {
	let editActorId: string;
	let editOwnerLocals: App.Locals;
	let editScrobbleId: string;
	let foreignScrobbleId: string;
	const originalListenedAt = new Date('2026-12-22T16:30:00Z');

	beforeAll(async () => {
		const [actor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/editowner',
				handle: '@editowner@fediscrobble.app',
				displayName: 'Edit Owner',
				isLocal: true
			})
			.returning();
		editActorId = actor.id;

		const [account] = await db
			.insert(localAccounts)
			.values({
				actorId: editActorId,
				username: 'editowner',
				instanceDomain: 'mastodon.social',
				mastodonActorUri: 'https://mastodon.social/@editowner',
				accessToken: 'dummy-edit-owner'
			})
			.returning();

		editOwnerLocals = {
			user: { actor, account }
		};

		const rec = await recordScrobble(editActorId, {
			artistName: 'Typo Artist',
			trackName: 'Typo Track (2000 Remaster)',
			albumName: 'Typo Album',
			source: 'listenbrainz',
			visibility: 'public',
			listenedAt: originalListenedAt,
			apActivityUri: 'https://fediscrobble.app/users/editowner/listens/orig-ap',
			atprotoUri: 'at://did:plc:editowner/fm.teal.feed.play/orig-at',
			skipFederation: true,
			skipStream: true
		});
		expect(rec.status).toBe('recorded');
		editScrobbleId = rec.scrobbleId!;

		const foreignRec = await recordScrobble(otherActorId, {
			artistName: 'Other User Artist',
			trackName: 'Other User Track',
			albumName: 'Other User Album',
			listenedAt: new Date('2026-12-22T17:00:00Z'),
			skipFederation: true,
			skipStream: true
		});
		expect(foreignRec.status).toBe('recorded');
		foreignScrobbleId = foreignRec.scrobbleId!;
	});

	it('enforces auth and ownership with 401 and 403 on both /users and /@ routes', async () => {
		const unauth = await usersProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest({
				scrobbleId: editScrobbleId,
				trackName: 'Hacked Track',
				artistName: 'Hacked Artist',
				albumName: ''
			}),
			locals: anonLocals
		} as Parameters<typeof usersProfileActions.editScrobble>[0]);
		expect(isActionFailure(unauth)).toBe(true);
		if (isActionFailure(unauth)) expect(unauth.status).toBe(401);

		const otherUserOnProfile = await shortProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest(
				{
					scrobbleId: editScrobbleId,
					trackName: 'Hacked Track',
					artistName: 'Hacked Artist',
					albumName: ''
				},
				'https://fediscrobble.app/@editowner'
			),
			locals: otherLocals
		} as Parameters<typeof shortProfileActions.editScrobble>[0]);
		expect(isActionFailure(otherUserOnProfile)).toBe(true);
		if (isActionFailure(otherUserOnProfile)) expect(otherUserOnProfile.status).toBe(403);

		const ownerTargetingOtherScrobble = await usersProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest({
				scrobbleId: foreignScrobbleId,
				trackName: 'Cross User Edit',
				artistName: 'Cross User Artist',
				albumName: ''
			}),
			locals: editOwnerLocals
		} as Parameters<typeof usersProfileActions.editScrobble>[0]);
		expect(isActionFailure(ownerTargetingOtherScrobble)).toBe(true);
		if (isActionFailure(ownerTargetingOtherScrobble)) {
			expect(ownerTargetingOtherScrobble.status).toBe(403);
		}
	});

	it('returns 400 with actionable errors on empty track/artist or oversized fields without mutating DB', async () => {
		const emptyTrack = await usersProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest({
				scrobbleId: editScrobbleId,
				trackName: '   ',
				artistName: 'Valid Artist',
				albumName: 'Valid Album'
			}),
			locals: editOwnerLocals
		} as Parameters<typeof usersProfileActions.editScrobble>[0]);
		expect(isActionFailure(emptyTrack)).toBe(true);
		if (isActionFailure(emptyTrack)) {
			expect(emptyTrack.status).toBe(400);
			expect((emptyTrack.data as { error?: string } | undefined)?.error).toContain('Track');
		}

		const emptyArtist = await shortProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest(
				{
					scrobbleId: editScrobbleId,
					trackName: 'Valid Track',
					artistName: '',
					albumName: 'Valid Album'
				},
				'https://fediscrobble.app/@editowner'
			),
			locals: editOwnerLocals
		} as Parameters<typeof shortProfileActions.editScrobble>[0]);
		expect(isActionFailure(emptyArtist)).toBe(true);
		if (isActionFailure(emptyArtist)) {
			expect(emptyArtist.status).toBe(400);
			expect((emptyArtist.data as { error?: string } | undefined)?.error).toContain('Artist');
		}

		const tooLongAlbum = await usersProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest({
				scrobbleId: editScrobbleId,
				trackName: 'Valid Track',
				artistName: 'Valid Artist',
				albumName: 'a'.repeat(301)
			}),
			locals: editOwnerLocals
		} as Parameters<typeof usersProfileActions.editScrobble>[0]);
		expect(isActionFailure(tooLongAlbum)).toBe(true);
		if (isActionFailure(tooLongAlbum)) {
			expect(tooLongAlbum.status).toBe(400);
			expect((tooLongAlbum.data as { error?: string } | undefined)?.error).toContain('300');
		}

		const [unchanged] = await db.select().from(scrobbles).where(eq(scrobbles.id, editScrobbleId));
		expect(unchanged.trackName).toBe('Typo Track (2000 Remaster)');
		expect(unchanged.artistName).toBe('Typo Artist');
		expect(unchanged.albumName).toBe('Typo Album');
	});

	it('updates metadata via /@ and /users routes, refreshes charts immediately, and clears releaseId when album is emptied', async () => {
		const res = await shortProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest(
				{
					scrobbleId: editScrobbleId,
					trackName: '  Everything In Its Right Place  ',
					artistName: '  Radiohead  ',
					albumName: '  Kid A  '
				},
				'https://fediscrobble.app/@editowner'
			),
			locals: editOwnerLocals
		} as Parameters<typeof shortProfileActions.editScrobble>[0]);
		expect(isActionFailure(res)).toBe(false);
		expect(res).toMatchObject({
			action: 'editScrobble',
			ok: true,
			scrobbleId: editScrobbleId,
			trackName: 'Everything In Its Right Place',
			artistName: 'Radiohead',
			albumName: 'Kid A'
		});

		const [row] = await db.select().from(scrobbles).where(eq(scrobbles.id, editScrobbleId));
		expect(row.listenedAt.getTime()).toBe(originalListenedAt.getTime());
		expect(row.source).toBe('listenbrainz');
		expect(row.visibility).toBe('public');
		expect(row.apActivityUri).toBe('https://fediscrobble.app/users/editowner/listens/orig-ap');
		expect(row.atprotoUri).toBe('at://did:plc:editowner/fm.teal.feed.play/orig-at');
		expect(row.releaseId).toBeTruthy();

		// Charts immediately reflect the edited artist, album, and track names
		const profileAfter = await _loadProfilePageData({
			identifier: 'editowner',
			url: new URL('https://fediscrobble.app/users/editowner?period=all'),
			locals: editOwnerLocals
		});
		expect(profileAfter.stats.topArtists[0]?.artistName).toBe('Radiohead');
		expect(profileAfter.stats.topAlbums[0]?.albumName).toBe('Kid A');
		expect(profileAfter.stats.recentScrobbles[0]?.trackName).toBe('Everything In Its Right Place');

		const topRes = await getActorTop({
			params: { handle: 'editowner' },
			url: new URL('https://fediscrobble.app/api/v1/actors/editowner/top?period=all')
		} as Parameters<typeof getActorTop>[0]);
		expect(topRes.status).toBe(200);
		const topBody = (await topRes.json()) as {
			top_artists: Array<{ artist: string }>;
			top_albums: Array<{ album: string }>;
			top_tracks: Array<{ track: string; artist: string }>;
		};
		expect(topBody.top_artists[0]?.artist).toBe('Radiohead');
		expect(topBody.top_albums[0]?.album).toBe('Kid A');
		expect(topBody.top_tracks[0]).toMatchObject({
			track: 'Everything In Its Right Place',
			artist: 'Radiohead'
		});

		// Clearing album sets albumName = '' and releaseId = null
		const clearRes = await usersProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest({
				scrobbleId: editScrobbleId,
				trackName: 'Everything In Its Right Place',
				artistName: 'Radiohead',
				albumName: ''
			}),
			locals: editOwnerLocals
		} as Parameters<typeof usersProfileActions.editScrobble>[0]);
		expect(isActionFailure(clearRes)).toBe(false);

		const [clearedRow] = await db.select().from(scrobbles).where(eq(scrobbles.id, editScrobbleId));
		expect(clearedRow.albumName).toBe('');
		expect(clearedRow.releaseId).toBeNull();
		expect(clearedRow.listenedAt.getTime()).toBe(originalListenedAt.getTime());

		const profileAfterClear = await _loadProfilePageData({
			identifier: 'editowner',
			url: new URL('https://fediscrobble.app/users/editowner?period=all'),
			locals: editOwnerLocals
		});
		expect(profileAfterClear.stats.topAlbums).toHaveLength(0);
	});

	it('updates MBID/ISRC/albumArtist fields, applies edits to matching listens, remembers exact rules, and rejects invalid IDs', async () => {
		const ts1 = new Date('2026-04-05T10:00:00.000Z');
		const ts2 = new Date('2026-04-05T11:00:00.000Z');
		const rec1 = await recordScrobble(editActorId, {
			trackName: 'Paranoid Androd',
			artistName: 'Radiohed',
			albumName: 'OK Compter',
			listenedAt: ts1,
			source: 'navidrome',
			visibility: 'public',
			skipFederation: true,
			skipStream: true
		});
		const rec2 = await recordScrobble(editActorId, {
			trackName: 'Paranoid Androd',
			artistName: 'Radiohed',
			albumName: 'OK Compter',
			listenedAt: ts2,
			source: 'navidrome',
			visibility: 'public',
			skipFederation: true,
			skipStream: true
		});
		expect(rec1.scrobbleId).toBeTruthy();
		expect(rec2.scrobbleId).toBeTruthy();

		// Invalid Recording MBID returns 400 and preserves original row
		const badMbid = await usersProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest({
				scrobbleId: rec1.scrobbleId!,
				trackName: 'Paranoid Android',
				artistName: 'Radiohead',
				albumName: 'OK Computer',
				recordingMbid: 'not-a-uuid'
			}),
			locals: editOwnerLocals
		} as Parameters<typeof usersProfileActions.editScrobble>[0]);
		expect(isActionFailure(badMbid)).toBe(true);
		if (isActionFailure(badMbid)) {
			expect(badMbid.status).toBe(400);
		}

		const recordingMbid = '9f9b3a12-4c8d-4e2a-9b1c-7d6e5f4a3b2c';
		const releaseMbid = 'b1d2c3e4-5f6a-7b8c-9d0e-1f2a3b4c5d6e';
		const isrc = 'GBAYE9701164';

		const res = await usersProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest({
				scrobbleId: rec1.scrobbleId!,
				trackName: 'Paranoid Android',
				artistName: 'Radiohead',
				albumName: 'OK Computer',
				albumArtist: 'Radiohead',
				recordingMbid,
				releaseMbid,
				isrc,
				applyToMatching: 'on',
				rememberRule: 'on'
			}),
			locals: editOwnerLocals
		} as Parameters<typeof usersProfileActions.editScrobble>[0]);

		expect(isActionFailure(res)).toBe(false);
		expect(res).toMatchObject({
			action: 'editScrobble',
			ok: true,
			scrobbleId: rec1.scrobbleId!,
			trackName: 'Paranoid Android',
			artistName: 'Radiohead',
			albumName: 'OK Computer',
			bulkUpdated: 1
		});
		expect((res as { ruleId?: string | null }).ruleId).toBeTruthy();

		// Both matching scrobbles should now have updated metadata, MBIDs, ISRC, and preserved timestamps
		const [row1] = await db.select().from(scrobbles).where(eq(scrobbles.id, rec1.scrobbleId!));
		const [row2] = await db.select().from(scrobbles).where(eq(scrobbles.id, rec2.scrobbleId!));
		for (const [row, expectedTs] of [
			[row1, ts1],
			[row2, ts2]
		] as const) {
			expect(row.trackName).toBe('Paranoid Android');
			expect(row.artistName).toBe('Radiohead');
			expect(row.albumName).toBe('OK Computer');
			expect(row.albumArtist).toBe('Radiohead');
			expect(row.recordingMbid).toBe(recordingMbid);
			expect(row.isrc).toBe(isrc);
			expect(row.listenedAt.getTime()).toBe(expectedTs.getTime());
			expect(row.releaseId).toBeTruthy();
		}

		// Verify release MBID was stored on the release row
		const [relRow] = await db.select().from(releases).where(eq(releases.id, row1.releaseId!));
		expect(relRow?.mbid).toBe(releaseMbid);

		// Verify remembered exact edit rule was saved
		const rules = await db.select().from(editRules).where(eq(editRules.actorId, editActorId));
		expect(
			rules.some(
				(r) =>
					r.kind === 'exact' &&
					r.matchArtist === 'radiohed' &&
					r.matchTrack === 'paranoid androd' &&
					r.replaceArtist === 'Radiohead' &&
					r.replaceTrack === 'Paranoid Android' &&
					r.replaceAlbum === 'OK Computer' &&
					r.replaceAlbumArtist === 'Radiohead'
			)
		).toBe(true);
	});

	it('clears per-scrobble optional fields when submitted empty and excludes self from applyToMatching', async () => {
		const recordingMbid = '7a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d';
		const releaseMbid = '12345678-1234-4234-8234-1234567890ab';
		const isrc = 'USRC17607839';

		const rec = await recordScrobble(editActorId, {
			artistName: 'ClearTest Artist',
			trackName: 'ClearTest Track',
			albumName: 'ClearTest Album',
			albumArtist: 'ClearTest Album Artist',
			recordingMbid,
			releaseMbid,
			isrc,
			listenedAt: new Date(Date.now() - 48 * 3600_000),
			visibility: 'public',
			source: 'manual'
		});
		expect(rec.status).toBe('recorded');

		// Editing only ISRC with applyToMatching=on must not double-count the edited row itself
		const sameMetaRes = await usersProfileActions.editScrobble({
			params: { identifier: 'editowner' },
			request: makeFormRequest({
				scrobbleId: rec.scrobbleId!,
				trackName: 'ClearTest Track',
				artistName: 'ClearTest Artist',
				albumName: 'ClearTest Album',
				albumArtist: '',
				recordingMbid: '',
				releaseMbid: '',
				isrc: '',
				applyToMatching: 'on'
			}),
			locals: editOwnerLocals
		} as Parameters<typeof usersProfileActions.editScrobble>[0]);

		expect(isActionFailure(sameMetaRes)).toBe(false);
		expect(sameMetaRes).toMatchObject({
			action: 'editScrobble',
			ok: true,
			scrobbleId: rec.scrobbleId!,
			bulkUpdated: 0
		});

		const [updated] = await db.select().from(scrobbles).where(eq(scrobbles.id, rec.scrobbleId!));
		expect(updated.albumArtist).toBeNull();
		expect(updated.recordingMbid).toBeNull();
		expect(updated.isrc).toBeNull();

		// Shared release MBID must remain untouched when releaseMbid input is blank
		const [relRow] = await db.select().from(releases).where(eq(releases.id, updated.releaseId!));
		expect(relRow?.mbid).toBe(releaseMbid);
	});
});

describe('Manual scrobble form action (_addScrobbleAction / addScrobble)', () => {
	let manualActorId: string;
	let manualOwnerLocals: App.Locals;

	beforeAll(async () => {
		const [actor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/vinyllistener',
				handle: '@vinyllistener@fediscrobble.app',
				displayName: 'Vinyl Listener',
				isLocal: true
			})
			.returning();
		manualActorId = actor.id;

		const [account] = await db
			.insert(localAccounts)
			.values({
				actorId: manualActorId,
				username: 'vinyllistener',
				instanceDomain: 'mastodon.social',
				mastodonActorUri: 'https://mastodon.social/@vinyllistener',
				accessToken: 'dummy-vinyl',
				defaultVisibility: 'unlisted'
			})
			.returning();

		manualOwnerLocals = {
			user: { actor, account }
		};
	});

	it('exposes owner defaultVisibility in _loadProfilePageData and hides it from visitors', async () => {
		const ownerView = await _loadProfilePageData({
			identifier: 'vinyllistener',
			url: new URL('https://fediscrobble.app/users/vinyllistener'),
			locals: manualOwnerLocals
		});
		expect(ownerView.isOwner).toBe(true);
		expect(ownerView.defaultVisibility).toBe('unlisted');

		const visitorView = await _loadProfilePageData({
			identifier: 'vinyllistener',
			url: new URL('https://fediscrobble.app/users/vinyllistener'),
			locals: anonLocals
		});
		expect(visitorView.isOwner).toBe(false);
		expect(visitorView.defaultVisibility).toBeNull();
	});

	it('rejects unauthenticated (401), non-owner (403), and unknown profile (404) submissions', async () => {
		const unauth = await usersProfileActions.addScrobble({
			params: { identifier: 'vinyllistener' },
			request: makeFormRequest(
				{ artistName: 'Miles Davis', trackName: 'So What' },
				'https://fediscrobble.app/users/vinyllistener'
			),
			locals: anonLocals
		} as Parameters<typeof usersProfileActions.addScrobble>[0]);
		expect(isActionFailure(unauth)).toBe(true);
		if (isActionFailure(unauth)) expect(unauth.status).toBe(401);

		const nonOwner = await shortProfileActions.addScrobble({
			params: { identifier: 'vinyllistener' },
			request: makeFormRequest(
				{ artistName: 'Miles Davis', trackName: 'So What' },
				'https://fediscrobble.app/@vinyllistener'
			),
			locals: otherLocals
		} as Parameters<typeof shortProfileActions.addScrobble>[0]);
		expect(isActionFailure(nonOwner)).toBe(true);
		if (isActionFailure(nonOwner)) expect(nonOwner.status).toBe(403);

		const unknownProfile = await _addScrobbleAction({
			identifier: 'doesnotexist',
			request: makeFormRequest({ artistName: 'Miles Davis', trackName: 'So What' }),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(unknownProfile)).toBe(true);
		if (isActionFailure(unknownProfile)) expect(unknownProfile.status).toBe(404);
	});

	it('validates required fields, 300-char caps, visibility, and timestamp bounds while preserving values', async () => {
		const missingArtist = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: '   ',
				trackName: 'Blue in Green',
				albumName: 'Kind of Blue',
				visibility: 'followers'
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(missingArtist)).toBe(true);
		if (isActionFailure(missingArtist)) {
			const data = missingArtist.data as unknown as { values?: Record<string, unknown> };
			expect(missingArtist.status).toBe(400);
			expect(data.values).toMatchObject({
				trackName: 'Blue in Green',
				albumName: 'Kind of Blue',
				visibility: 'followers'
			});
		}

		const missingTrack = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: 'Miles Davis',
				trackName: ''
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(missingTrack)).toBe(true);
		if (isActionFailure(missingTrack)) {
			const data = missingTrack.data as unknown as { values?: Record<string, unknown> };
			expect(missingTrack.status).toBe(400);
			expect(data.values?.artistName).toBe('Miles Davis');
		}

		const tooLongAlbum = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: 'Miles Davis',
				trackName: 'Freddie Freeloader',
				albumName: 'A'.repeat(301)
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(tooLongAlbum)).toBe(true);
		if (isActionFailure(tooLongAlbum)) expect(tooLongAlbum.status).toBe(400);

		const invalidVisibility = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: 'Miles Davis',
				trackName: 'Flamenco Sketches',
				visibility: 'secret'
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(invalidVisibility)).toBe(true);
		if (isActionFailure(invalidVisibility)) expect(invalidVisibility.status).toBe(400);

		const missingCustomDate = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: 'Miles Davis',
				trackName: 'All Blues',
				timestampMode: 'custom',
				listenedAt: ''
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(missingCustomDate)).toBe(true);
		if (isActionFailure(missingCustomDate)) expect(missingCustomDate.status).toBe(400);

		const invalidCalendarDate = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: 'Miles Davis',
				trackName: 'All Blues',
				timestampMode: 'custom',
				listenedAt: '2026-02-30T12:00'
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(invalidCalendarDate)).toBe(true);
		if (isActionFailure(invalidCalendarDate)) expect(invalidCalendarDate.status).toBe(400);

		const farFuture = new Date(Date.now() + 10 * 60 * 1000).toISOString();
		const futureRes = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: 'Miles Davis',
				trackName: 'All Blues',
				timestampMode: 'custom',
				listenedAt: farFuture
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(futureRes)).toBe(true);
		if (isActionFailure(futureRes)) {
			const data = futureRes.data as unknown as {
				error?: string;
				values?: Record<string, unknown>;
			};
			expect(futureRes.status).toBe(400);
			expect(data.error).toContain('5 minutes');
			expect(data.values?.listenedAt).toBe(farFuture);
		}
	});

	it('records manual spins with default visibility fallback, optional album, and custom timestamps', async () => {
		// 1. Default visibility fallback ('unlisted') and no album via /users route
		const resDefault = await usersProfileActions.addScrobble({
			params: { identifier: 'vinyllistener' },
			request: makeFormRequest(
				{
					artistName: 'John Coltrane',
					trackName: 'Naima',
					timestampMode: 'now'
				},
				'https://fediscrobble.app/users/vinyllistener'
			),
			locals: manualOwnerLocals
		} as Parameters<typeof usersProfileActions.addScrobble>[0]);
		expect(isActionFailure(resDefault)).toBe(false);
		expect(resDefault).toMatchObject({
			action: 'addScrobble',
			ok: true,
			artistName: 'John Coltrane',
			trackName: 'Naima'
		});

		const scrobbleId1 = (resDefault as { scrobbleId: string }).scrobbleId;
		const [row1] = await db.select().from(scrobbles).where(eq(scrobbles.id, scrobbleId1));
		expect(row1.source).toBe('manual');
		expect(row1.visibility).toBe('unlisted');
		expect(row1.albumName).toBe('');
		expect(row1.releaseId).toBeNull();

		// 2. Custom ISO timestamp with album and explicit visibility via /@ route
		const customIso = '2025-06-15T18:30:00Z';
		const resCustomIso = await shortProfileActions.addScrobble({
			params: { identifier: 'vinyllistener' },
			request: makeFormRequest(
				{
					artistName: 'Miles Davis',
					trackName: 'So What',
					albumName: 'Kind of Blue',
					timestampMode: 'custom',
					listenedAt: customIso,
					visibility: 'public'
				},
				'https://fediscrobble.app/@vinyllistener'
			),
			locals: manualOwnerLocals
		} as Parameters<typeof shortProfileActions.addScrobble>[0]);
		expect(isActionFailure(resCustomIso)).toBe(false);

		const scrobbleId2 = (resCustomIso as { scrobbleId: string }).scrobbleId;
		const [row2] = await db.select().from(scrobbles).where(eq(scrobbles.id, scrobbleId2));
		expect(row2.source).toBe('manual');
		expect(row2.visibility).toBe('public');
		expect(row2.listenedAt.toISOString()).toBe('2025-06-15T18:30:00.000Z');
		expect(row2.releaseId).toBeTruthy();

		const [releaseRow] = await db.select().from(releases).where(eq(releases.id, row2.releaseId!));
		expect(releaseRow?.albumName).toBe('Kind of Blue');

		// 3. Custom datetime-local with tzOffsetMinutes (UTC-4 -> +240 minutes)
		const resLocalTz = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: 'Bill Evans',
				trackName: 'Peace Piece',
				timestampMode: 'custom',
				listenedAt: '2025-07-01T14:15',
				tzOffsetMinutes: '240',
				visibility: 'followers'
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(resLocalTz)).toBe(false);

		const scrobbleId3 = (resLocalTz as { scrobbleId: string }).scrobbleId;
		const [row3] = await db.select().from(scrobbles).where(eq(scrobbles.id, scrobbleId3));
		expect(row3.listenedAt.toISOString()).toBe('2025-07-01T18:15:00.000Z');
		expect(row3.visibility).toBe('followers');
	});

	it('returns HTTP 409 duplicate notice without inserting a second row within 120 seconds', async () => {
		const ts = '2025-08-20T20:00:00Z';
		const first = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: 'Pharoah Sanders',
				trackName: 'The Creator Has a Master Plan',
				albumName: 'Karma',
				timestampMode: 'custom',
				listenedAt: ts
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(first)).toBe(false);

		const duplicate = await _addScrobbleAction({
			identifier: 'vinyllistener',
			request: makeFormRequest({
				artistName: 'Pharoah Sanders',
				trackName: 'The Creator Has a Master Plan',
				albumName: 'Karma',
				timestampMode: 'custom',
				listenedAt: '2025-08-20T20:01:00Z'
			}),
			locals: manualOwnerLocals
		});
		expect(isActionFailure(duplicate)).toBe(true);
		if (isActionFailure(duplicate)) {
			const data = duplicate.data as unknown as {
				duplicate?: boolean;
				values?: Record<string, unknown>;
			};
			expect(duplicate.status).toBe(409);
			expect(data.duplicate).toBe(true);
			expect(data.values).toMatchObject({
				artistName: 'Pharoah Sanders',
				trackName: 'The Creator Has a Master Plan',
				albumName: 'Karma',
				timestampMode: 'custom',
				listenedAt: '2025-08-20T20:01:00Z'
			});
		}

		const rows = await db.select().from(scrobbles).where(eq(scrobbles.actorId, manualActorId));
		const matching = rows.filter((r) => r.trackName === 'The Creator Has a Master Plan');
		expect(matching).toHaveLength(1);
	});
});

describe('Inline activity chart, entity filters, and paginated chart drawers', () => {
	let chartActorId: string;
	let chartOwnerLocals: App.Locals;
	let followerLocals: App.Locals;
	let emptyActorId: string;
	let publicReleaseId: string;
	let publicTrackKey: string;
	let followersOnlyReleaseId: string;
	let followersOnlyTrackKey: string;
	let publicDayIso: string;

	beforeAll(async () => {
		const [chartActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/chartfan',
				handle: '@chartfan@fediscrobble.app',
				displayName: 'Chart Fan',
				isLocal: true
			})
			.returning();
		chartActorId = chartActor.id;

		const [chartAccount] = await db
			.insert(localAccounts)
			.values({
				actorId: chartActorId,
				username: 'chartfan',
				instanceDomain: 'mastodon.social',
				mastodonActorUri: 'https://mastodon.social/@chartfan',
				accessToken: 'dummy-chartfan'
			})
			.returning();
		chartOwnerLocals = { user: { actor: chartActor, account: chartAccount } };

		const [followerActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/chartfollower',
				handle: '@chartfollower@fediscrobble.app',
				displayName: 'Chart Follower',
				isLocal: true
			})
			.returning();
		const [followerAccount] = await db
			.insert(localAccounts)
			.values({
				actorId: followerActor.id,
				username: 'chartfollower',
				instanceDomain: 'mastodon.social',
				mastodonActorUri: 'https://mastodon.social/@chartfollower',
				accessToken: 'dummy-chartfollower'
			})
			.returning();
		followerLocals = { user: { actor: followerActor, account: followerAccount } };

		await db.insert(apFollows).values({
			followerActorId: followerActor.id,
			targetActorId: chartActorId,
			state: 'accepted'
		});

		const [emptyActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/emptylistener',
				handle: '@emptylistener@fediscrobble.app',
				displayName: 'Empty Listener',
				isLocal: true
			})
			.returning();
		emptyActorId = emptyActor.id;
		await db.insert(localAccounts).values({
			actorId: emptyActorId,
			username: 'emptylistener',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@emptylistener',
			accessToken: 'dummy-empty'
		});

		const nowMs = Date.now();
		const dayMs = 24 * 60 * 60 * 1000;
		const twoDaysAgo = new Date(nowMs - 2 * dayMs);
		publicDayIso = twoDaysAgo.toISOString().slice(0, 10);

		// Seed 30 distinct public artists/albums/tracks inside the past 30 days
		for (let i = 1; i <= 30; i += 1) {
			const plays = i === 1 ? 4 : i === 2 ? 3 : 1;
			for (let p = 0; p < plays; p += 1) {
				const listenedAt = new Date(twoDaysAgo.getTime() - i * 3600_000 + p * 180_000);
				const res = await recordScrobble(chartActorId, {
					artistName: `Chart Artist ${String(i).padStart(2, '0')}`,
					trackName: `Chart Track ${String(i).padStart(2, '0')}`,
					albumName: `Chart Album ${String(i).padStart(2, '0')}`,
					listenedAt,
					visibility: 'public',
					skipFederation: true,
					skipStream: true
				});
				expect(res.status).toBe('recorded');
				if (i === 1 && p === 0 && res.releaseId) {
					publicReleaseId = res.releaseId;
				}
			}
		}

		const [firstTrackRow] = await db
			.select({ normalizedTrackKey: scrobbles.normalizedTrackKey })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, chartActorId))
			.limit(1);
		publicTrackKey = firstTrackRow.normalizedTrackKey;

		// Seed followers-only scrobbles in the past 7 days
		const secretRes = await recordScrobble(chartActorId, {
			artistName: 'Secret Followers Artist',
			trackName: 'Secret Followers Track',
			albumName: 'Secret Followers Album',
			listenedAt: new Date(nowMs - dayMs),
			visibility: 'followers',
			skipFederation: true,
			skipStream: true
		});
		expect(secretRes.status).toBe('recorded');
		followersOnlyReleaseId = secretRes.releaseId!;
		const [secretRow] = await db
			.select({ normalizedTrackKey: scrobbles.normalizedTrackKey })
			.from(scrobbles)
			.where(eq(scrobbles.id, secretRes.scrobbleId!));
		followersOnlyTrackKey = secretRow.normalizedTrackKey;
	});

	it('computes listeningActivity buckets and chartTotals across periods and handles empty periods without NaN', async () => {
		const stats30d = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL('https://fediscrobble.app/users/chartfan?period=30d'),
			locals: anonLocals
		});
		expect(stats30d.stats.listeningActivity.granularity).toBe('day');
		expect(stats30d.stats.listeningActivity.totalSpins).toBe(35);
		expect(Number.isFinite(stats30d.stats.listeningActivity.averagePerBucket)).toBe(true);
		expect(stats30d.stats.chartTotals).toEqual({ artists: 30, albums: 30, tracks: 30 });

		const stats90d = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL('https://fediscrobble.app/users/chartfan?period=90d'),
			locals: anonLocals
		});
		expect(stats90d.stats.listeningActivity.granularity).toBe('week');
		expect(stats90d.stats.listeningActivity.totalSpins).toBe(35);

		const stats1y = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL('https://fediscrobble.app/users/chartfan?period=1y'),
			locals: anonLocals
		});
		expect(stats1y.stats.listeningActivity.granularity).toBe('month');
		expect(stats1y.stats.listeningActivity.totalSpins).toBe(35);

		const emptyAll = await _loadProfilePageData({
			identifier: 'emptylistener',
			url: new URL('https://fediscrobble.app/users/emptylistener?period=all'),
			locals: anonLocals
		});
		expect(emptyAll.stats.listeningActivity.totalSpins).toBe(0);
		expect(emptyAll.stats.listeningActivity.averagePerBucket).toBe(0);
		expect(Number.isNaN(emptyAll.stats.listeningActivity.averagePerBucket)).toBe(false);
		expect(emptyAll.stats.listeningActivity.buckets).toEqual([]);
		expect(emptyAll.stats.chartTotals).toEqual({ artists: 0, albums: 0, tracks: 0 });
	});

	it('filters Recent spins accurately by exact artist, release, track, and timeline date range', async () => {
		const byArtist = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL('https://fediscrobble.app/users/chartfan?period=30d&artist=Chart+Artist+01'),
			locals: anonLocals
		});
		expect(byArtist.filters.hasActiveFilters).toBe(true);
		expect(byArtist.filters.artist).toBe('Chart Artist 01');
		expect(byArtist.stats.recentScrobbles).toHaveLength(4);
		expect(byArtist.stats.recentScrobbles.every((s) => s.artistName === 'Chart Artist 01')).toBe(
			true
		);

		const byRelease = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL(
				`https://fediscrobble.app/users/chartfan?period=30d&release=${encodeURIComponent(publicReleaseId)}`
			),
			locals: anonLocals
		});
		expect(byRelease.filters.hasActiveFilters).toBe(true);
		expect(byRelease.filters.releaseLabel).toBe('Chart Album 01 — Chart Artist 01');
		expect(byRelease.stats.recentScrobbles).toHaveLength(4);
		expect(byRelease.stats.recentScrobbles.every((s) => s.releaseId === publicReleaseId)).toBe(
			true
		);

		const byTrack = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL(
				`https://fediscrobble.app/users/chartfan?period=30d&track=${encodeURIComponent(publicTrackKey)}`
			),
			locals: anonLocals
		});
		expect(byTrack.filters.hasActiveFilters).toBe(true);
		expect(byTrack.filters.trackLabel).toBe('Chart Track 01 — Chart Artist 01');
		expect(byTrack.stats.recentScrobbles).toHaveLength(4);

		const byDate = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL(
				`https://fediscrobble.app/users/chartfan?period=30d&from=${publicDayIso}&to=${publicDayIso}`
			),
			locals: anonLocals
		});
		expect(byDate.filters.hasActiveFilters).toBe(true);
		expect(byDate.stats.recentScrobbles.length).toBeGreaterThan(0);
		expect(
			byDate.stats.recentScrobbles.every(
				(s) => s.listenedAt.toISOString().slice(0, 10) === publicDayIso
			)
		).toBe(true);
	});

	it('paginates /users/[identifier]/charts at 25 items per page and validates params', async () => {
		const res1 = await getProfileCharts({
			params: { identifier: 'chartfan' },
			url: new URL(
				'https://fediscrobble.app/users/chartfan/charts?category=artists&period=30d&page=1'
			),
			locals: anonLocals
		} as Parameters<typeof getProfileCharts>[0]);
		expect(res1.status).toBe(200);
		const page1 = (await res1.json()) as {
			page: number;
			totalCount: number;
			totalPages: number;
			maxPlayCount: number;
			items: Array<{ rank: number; artistName: string; playCount: number }>;
		};
		expect(page1.page).toBe(1);
		expect(page1.totalCount).toBe(30);
		expect(page1.totalPages).toBe(2);
		expect(page1.maxPlayCount).toBe(4);
		expect(page1.items).toHaveLength(25);
		expect(page1.items[0]).toMatchObject({ rank: 1, artistName: 'Chart Artist 01', playCount: 4 });
		expect(page1.items[24].rank).toBe(25);

		const res2 = await getProfileCharts({
			params: { identifier: 'chartfan' },
			url: new URL(
				'https://fediscrobble.app/users/chartfan/charts?category=artists&period=30d&page=2'
			),
			locals: anonLocals
		} as Parameters<typeof getProfileCharts>[0]);
		expect(res2.status).toBe(200);
		const page2 = (await res2.json()) as {
			page: number;
			maxPlayCount: number;
			items: Array<{ rank: number; artistName: string; playCount: number }>;
		};
		expect(page2.page).toBe(2);
		expect(page2.maxPlayCount).toBe(4);
		expect(page2.items).toHaveLength(5);
		expect(page2.items[0].rank).toBe(26);
		expect(page2.items[4].rank).toBe(30);

		const badCategory = await getProfileCharts({
			params: { identifier: 'chartfan' },
			url: new URL('https://fediscrobble.app/users/chartfan/charts?category=invalid'),
			locals: anonLocals
		} as Parameters<typeof getProfileCharts>[0]);
		expect(badCategory.status).toBe(400);

		const unknownUser = await getProfileCharts({
			params: { identifier: 'nobody-here' },
			url: new URL('https://fediscrobble.app/users/nobody-here/charts?category=albums'),
			locals: anonLocals
		} as Parameters<typeof getProfileCharts>[0]);
		expect(unknownUser.status).toBe(404);
	});

	it('excludes followers-only scrobbles for unauthorized viewers and includes them for owners and accepted followers', async () => {
		const anonData = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL(
				`https://fediscrobble.app/users/chartfan?period=30d&release=${encodeURIComponent(followersOnlyReleaseId)}`
			),
			locals: anonLocals
		});
		expect(anonData.stats.listeningActivity.totalSpins).toBe(35);
		expect(anonData.stats.chartTotals).toEqual({ artists: 30, albums: 30, tracks: 30 });
		expect(anonData.stats.recentScrobbles).toHaveLength(0);
		expect(anonData.filters.releaseLabel).toBeNull();

		const anonTrackProbe = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL(
				`https://fediscrobble.app/users/chartfan?period=30d&track=${encodeURIComponent(followersOnlyTrackKey)}`
			),
			locals: otherLocals
		});
		expect(anonTrackProbe.stats.recentScrobbles).toHaveLength(0);
		expect(anonTrackProbe.filters.trackLabel).toBeNull();

		const anonChartsRes = await getProfileCharts({
			params: { identifier: 'chartfan' },
			url: new URL(
				'https://fediscrobble.app/users/chartfan/charts?category=artists&period=30d&page=2'
			),
			locals: otherLocals
		} as Parameters<typeof getProfileCharts>[0]);
		const anonCharts = (await anonChartsRes.json()) as {
			totalCount: number;
			items: Array<{ artistName: string }>;
		};
		expect(anonCharts.totalCount).toBe(30);
		expect(anonCharts.items.some((i) => i.artistName === 'Secret Followers Artist')).toBe(false);

		// Accepted follower sees followers-only scrobbles in timeline, totals, drawer, and filters
		const followerData = await _loadProfilePageData({
			identifier: 'chartfan',
			url: new URL(
				`https://fediscrobble.app/users/chartfan?period=30d&release=${encodeURIComponent(followersOnlyReleaseId)}`
			),
			locals: followerLocals
		});
		expect(followerData.stats.listeningActivity.totalSpins).toBe(36);
		expect(followerData.stats.chartTotals).toEqual({ artists: 31, albums: 31, tracks: 31 });
		expect(followerData.stats.recentScrobbles).toHaveLength(1);
		expect(followerData.filters.releaseLabel).toBe(
			'Secret Followers Album — Secret Followers Artist'
		);

		const ownerChartsRes = await getProfileCharts({
			params: { identifier: 'chartfan' },
			url: new URL(
				'https://fediscrobble.app/users/chartfan/charts?category=artists&period=30d&page=2'
			),
			locals: chartOwnerLocals
		} as Parameters<typeof getProfileCharts>[0]);
		const ownerCharts = (await ownerChartsRes.json()) as {
			totalCount: number;
			items: Array<{ artistName: string }>;
		};
		expect(ownerCharts.totalCount).toBe(31);
		expect(ownerCharts.items.some((i) => i.artistName === 'Secret Followers Artist')).toBe(true);
	});
});

describe('addAlbumScrobbles batch manual album logging action', () => {
	const REL_MBID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
	const REC1_MBID = '11111111-2222-3333-4444-555555555551';
	const REC2_MBID = '11111111-2222-3333-4444-555555555552';
	const TRACK1_MBID = '22222222-2222-3333-4444-555555555551';
	const ARTIST_MBID = '99999999-8888-7777-6666-555555555555';

	it('rejects unauthenticated and non-owner submissions with 401 and 403', async () => {
		const payload = JSON.stringify([
			{
				trackName: 'Wildlife Analysis',
				artistName: 'Boards of Canada',
				listenedAtMs: Date.now() - 120_000
			}
		]);

		const unauth = await usersProfileActions.addAlbumScrobbles({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ tracks: payload }),
			locals: anonLocals
		} as Parameters<typeof usersProfileActions.addAlbumScrobbles>[0]);
		expect(isActionFailure(unauth)).toBe(true);
		if (isActionFailure(unauth)) expect(unauth.status).toBe(401);

		const nonOwner = await shortProfileActions.addAlbumScrobbles({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ tracks: payload }),
			locals: otherLocals
		} as Parameters<typeof shortProfileActions.addAlbumScrobbles>[0]);
		expect(isActionFailure(nonOwner)).toBe(true);
		if (isActionFailure(nonOwner)) expect(nonOwner.status).toBe(403);
	});

	it('validates track count cap (100) and blocks timestamps > 5 minutes in the future', async () => {
		const baseMs = Date.now() - 3_600_000;
		const oversized = Array.from({ length: 101 }, (_, i) => ({
			trackName: `Track ${i + 1}`,
			artistName: 'Batch Artist',
			listenedAtMs: baseMs + i * 10_000
		}));
		const tooMany = await usersProfileActions.addAlbumScrobbles({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ tracks: JSON.stringify(oversized) }),
			locals: ownerLocals
		} as Parameters<typeof usersProfileActions.addAlbumScrobbles>[0]);
		expect(isActionFailure(tooMany)).toBe(true);
		if (isActionFailure(tooMany)) {
			expect(tooMany.status).toBe(400);
			expect((tooMany.data as { error?: string } | undefined)?.error).toContain('100');
		}

		const futureTrack = JSON.stringify([
			{
				trackName: 'Future Track',
				artistName: 'Batch Artist',
				listenedAtMs: Date.now() + 10 * 60 * 1000
			}
		]);
		const futureRes = await usersProfileActions.addAlbumScrobbles({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ tracks: futureTrack }),
			locals: ownerLocals
		} as Parameters<typeof usersProfileActions.addAlbumScrobbles>[0]);
		expect(isActionFailure(futureRes)).toBe(true);
		if (isActionFailure(futureRes)) {
			expect(futureRes.status).toBe(400);
			expect((futureRes.data as { error?: string } | undefined)?.error).toContain(
				'5 minutes in the future'
			);
		}
	});

	it('records batch album tracks with MBIDs, manual source, staggered times, and skips duplicates on overlap', async () => {
		const t1 = Date.now() - 900_000;
		const t2 = t1 + 77_000;
		const t3 = t2 + 383_000;

		const firstBatch = await usersProfileActions.addAlbumScrobbles({
			params: { identifier: 'webowner' },
			request: makeFormRequest({
				albumName: 'Music Has the Right to Children',
				albumArtist: 'Boards of Canada',
				releaseMbid: REL_MBID,
				visibility: 'unlisted',
				tracks: JSON.stringify([
					{
						trackName: 'Wildlife Analysis',
						artistName: 'Boards of Canada',
						listenedAtMs: t1,
						durationMs: 77_000,
						recordingMbid: REC1_MBID,
						trackMbId: TRACK1_MBID,
						artistMbids: [{ name: 'Boards of Canada', mbid: ARTIST_MBID }],
						isrc: 'GBBPW9800012'
					},
					{
						trackName: 'An Eagle in Your Mind',
						artistName: 'Boards of Canada',
						listenedAtMs: t2,
						durationMs: 383_000,
						recordingMbid: REC2_MBID,
						artistMbids: [{ name: 'Boards of Canada', mbid: ARTIST_MBID }]
					}
				])
			}),
			locals: ownerLocals
		} as Parameters<typeof usersProfileActions.addAlbumScrobbles>[0]);

		expect(isActionFailure(firstBatch)).toBe(false);
		expect(firstBatch).toMatchObject({
			action: 'addAlbumScrobbles',
			ok: true,
			recorded: 2,
			duplicates: 0,
			albumName: 'Music Has the Right to Children'
		});

		const rows = await db.select().from(scrobbles).where(eq(scrobbles.recordingMbid, REC1_MBID));
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			actorId: ownerActorId,
			trackName: 'Wildlife Analysis',
			artistName: 'Boards of Canada',
			albumName: 'Music Has the Right to Children',
			source: 'manual',
			visibility: 'unlisted',
			durationMs: 77_000,
			recordingMbid: REC1_MBID,
			trackMbId: TRACK1_MBID,
			isrc: 'GBBPW9800012'
		});
		expect(rows[0].listenedAt.getTime()).toBe(t1);

		// Re-submitting with 1 overlapping track and 1 new track skips duplicate without failing batch
		const overlapBatch = await shortProfileActions.addAlbumScrobbles({
			params: { identifier: 'webowner' },
			request: makeFormRequest({
				albumName: 'Music Has the Right to Children',
				albumArtist: 'Boards of Canada',
				releaseMbid: REL_MBID,
				visibility: 'unlisted',
				tracks: JSON.stringify([
					{
						trackName: 'An Eagle in Your Mind',
						artistName: 'Boards of Canada',
						listenedAtMs: t2 + 5_000,
						durationMs: 383_000,
						recordingMbid: REC2_MBID
					},
					{
						trackName: 'The Color of the Fire',
						artistName: 'Boards of Canada',
						listenedAtMs: t3,
						durationMs: 105_000
					}
				])
			}),
			locals: ownerLocals
		} as Parameters<typeof shortProfileActions.addAlbumScrobbles>[0]);

		expect(isActionFailure(overlapBatch)).toBe(false);
		expect(overlapBatch).toMatchObject({
			action: 'addAlbumScrobbles',
			ok: true,
			recorded: 1,
			duplicates: 1
		});
	});

	it('rejects oversized album batch JSON payloads before parsing', async () => {
		const oversizedJson = 'x'.repeat(260_000);
		const res = await usersProfileActions.addAlbumScrobbles({
			params: { identifier: 'webowner' },
			request: makeFormRequest({ tracks: oversizedJson }),
			locals: ownerLocals
		} as Parameters<typeof usersProfileActions.addAlbumScrobbles>[0]);
		expect(isActionFailure(res)).toBe(true);
		if (isActionFailure(res)) {
			expect(res.status).toBe(400);
			expect((res.data as { error?: string } | undefined)?.error).toContain('too large');
		}
	});
});
