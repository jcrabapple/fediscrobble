import { beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { followActorByHandleOrUri } from './federation';
import { getProfileStats, recordScrobble, updateNowPlaying } from './scrobble';
import { getFriendsFeed, getGlobalDiscovery, isAcceptedFollower } from './social';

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
});
