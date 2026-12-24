import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { followActorByHandleOrUri, unfollowByFollowId } from './federation';
import { getProfileStats, recordScrobble, updateNowPlaying } from './scrobble';
import {
	getFriendsFeed,
	getGlobalDiscovery,
	getViewerFollowStatus,
	isAcceptedFollower
} from './social';
import { _loadProfilePageData } from '../../routes/users/[identifier]/+page.server';

let aliceId: string;
let bobId: string;

beforeAll(async () => {
	const [alice] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/alice',
			handle: '@alice@fediscrobble.app',
			displayName: 'Alice',
			isLocal: true
		})
		.returning({ id: actors.id });
	aliceId = alice.id;

	await db.insert(localAccounts).values({
		actorId: aliceId,
		username: 'alice',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@alice',
		accessToken: 'tok_alice'
	});

	const [bob] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/bob',
			handle: '@bob@fediscrobble.app',
			displayName: 'Bob',
			isLocal: true
		})
		.returning({ id: actors.id });
	bobId = bob.id;

	await db.insert(localAccounts).values({
		actorId: bobId,
		username: 'bob',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@bob',
		accessToken: 'tok_bob'
	});

	await recordScrobble(aliceId, {
		artistName: 'Alkaline Trio',
		trackName: 'Radio',
		albumName: 'Maybe I Will Catch Fire',
		visibility: 'public',
		skipFederation: true
	});

	await recordScrobble(aliceId, {
		artistName: 'Kacey Musgraves',
		trackName: 'Slow Burn',
		albumName: 'Golden Hour',
		visibility: 'followers',
		skipFederation: true
	});

	await updateNowPlaying(aliceId, {
		artistName: 'Alkaline Trio',
		trackName: 'Radio',
		albumName: 'Maybe I Will Catch Fire',
		durationMs: 250_000
	});
});

describe('visibility scopes, global discovery, and friends listening room', () => {
	it('hides followers-only plays from anonymous viewers and global leaderboards', async () => {
		const anonStats = await getProfileStats(aliceId, 'all', { includeFollowersOnly: false });
		expect(anonStats.recentScrobbles.map((s) => s.trackName)).toEqual(['Radio']);

		const ownerStats = await getProfileStats(aliceId, 'all', { includeFollowersOnly: true });
		expect(ownerStats.recentScrobbles.map((s) => s.trackName)).toContain('Slow Burn');

		const global = await getGlobalDiscovery();
		expect(global.justPlayed.map((p) => p.trackName)).toContain('Radio');
		expect(global.justPlayed.map((p) => p.trackName)).not.toContain('Slow Burn');
		expect(global.weeklySummary.totalListeners).toBeGreaterThanOrEqual(1);
	});

	it('exposes live listening room and followers-only plays after following', async () => {
		expect(await isAcceptedFollower(bobId, aliceId)).toBe(false);

		const res = await followActorByHandleOrUri(bobId, 'bob', '@alice@fediscrobble.app');
		expect(res.state).toBe('accepted');
		expect(await isAcceptedFollower(bobId, aliceId)).toBe(true);

		const feed = await getFriendsFeed(bobId);
		expect(feed.listeningRoom.map((r) => r.trackName)).toContain('Radio');
		expect(feed.recentPlays.map((p) => p.trackName)).toContain('Slow Burn');
	});

	it('returns viewerFollow status and followId across accepted, pending, unfollowed, owner, and anonymous views', async () => {
		const [aliceActor] = await db.select().from(actors).where(eq(actors.id, aliceId)).limit(1);
		const [aliceAccount] = await db
			.select()
			.from(localAccounts)
			.where(eq(localAccounts.actorId, aliceId))
			.limit(1);
		const [bobActor] = await db.select().from(actors).where(eq(actors.id, bobId)).limit(1);
		const [bobAccount] = await db
			.select()
			.from(localAccounts)
			.where(eq(localAccounts.actorId, bobId))
			.limit(1);

		const profileUrl = new URL('https://fediscrobble.app/users/alice?period=all');

		// Anonymous viewer gets viewerFollow: null and cannot see followers-only plays
		expect(await getViewerFollowStatus(null, aliceId)).toEqual({ followId: null, state: null });
		expect(await getViewerFollowStatus(aliceId, aliceId)).toEqual({ followId: null, state: null });
		const anonData = await _loadProfilePageData({
			identifier: 'alice',
			url: profileUrl,
			locals: { user: null }
		});
		expect(anonData.viewerFollow).toBeNull();
		expect(anonData.stats.recentScrobbles.map((s) => s.trackName)).toEqual(['Radio']);

		// Owner gets viewerFollow: null and sees followers-only plays
		const ownerData = await _loadProfilePageData({
			identifier: 'alice',
			url: profileUrl,
			locals: { user: { actor: aliceActor, account: aliceAccount } }
		});
		expect(ownerData.isOwner).toBe(true);
		expect(ownerData.viewerFollow).toBeNull();
		expect(ownerData.stats.recentScrobbles.map((s) => s.trackName)).toContain('Slow Burn');

		// Bob is currently an accepted follower of Alice from the previous test
		const acceptedStatus = await getViewerFollowStatus(bobId, aliceId);
		expect(acceptedStatus.state).toBe('accepted');
		expect(acceptedStatus.followId).toBeTruthy();

		const bobAcceptedData = await _loadProfilePageData({
			identifier: 'alice',
			url: profileUrl,
			locals: { user: { actor: bobActor, account: bobAccount } }
		});
		expect(bobAcceptedData.viewerFollow).toEqual(acceptedStatus);
		expect(bobAcceptedData.stats.recentScrobbles.map((s) => s.trackName)).toContain('Slow Burn');

		// Unfollowing clears viewerFollow and hides followers-only plays
		await unfollowByFollowId(bobId, 'bob', acceptedStatus.followId!);
		const unfollowedData = await _loadProfilePageData({
			identifier: 'alice',
			url: profileUrl,
			locals: { user: { actor: bobActor, account: bobAccount } }
		});
		expect(unfollowedData.viewerFollow).toEqual({ followId: null, state: null });
		expect(unfollowedData.stats.recentScrobbles.map((s) => s.trackName)).toEqual(['Radio']);

		// Requiring follow approval makes new follow requests pending (no followers-only access yet)
		await db
			.update(localAccounts)
			.set({ requireFollowApproval: true })
			.where(eq(localAccounts.actorId, aliceId));

		const pendingRes = await followActorByHandleOrUri(bobId, 'bob', '@alice@fediscrobble.app');
		expect(pendingRes.state).toBe('pending');

		const pendingData = await _loadProfilePageData({
			identifier: 'alice',
			url: profileUrl,
			locals: { user: { actor: bobActor, account: bobAccount } }
		});
		expect(pendingData.viewerFollow?.state).toBe('pending');
		expect(pendingData.viewerFollow?.followId).toBeTruthy();
		expect(pendingData.stats.recentScrobbles.map((s) => s.trackName)).toEqual(['Radio']);
	});
});
