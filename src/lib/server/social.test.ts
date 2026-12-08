import { beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { followActorByHandleOrUri } from './federation';
import { getProfileStats, recordScrobble, updateNowPlaying } from './scrobble';
import { getFriendsFeed, getGlobalDiscovery, isAcceptedFollower } from './social';
import { POST as pinCover } from '../../routes/api/releases/[id]/cover/+server';

let aliceId: string;
let bobId: string;
let aliceReleaseId: string;

beforeAll(async () => {
	const [alice] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.snakepit.us/users/alice',
			handle: '@alice@fediscrobble.snakepit.us',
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
			uri: 'https://fediscrobble.snakepit.us/users/bob',
			handle: '@bob@fediscrobble.snakepit.us',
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

	const pub = await recordScrobble(aliceId, {
		artistName: 'Alkaline Trio',
		trackName: 'Radio',
		albumName: 'Maybe I Will Catch Fire',
		visibility: 'public',
		skipFederation: true
	});
	aliceReleaseId = pub.releaseId!;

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

		const res = await followActorByHandleOrUri(bobId, 'bob', '@alice@fediscrobble.snakepit.us');
		expect(res.state).toBe('accepted');
		expect(await isAcceptedFollower(bobId, aliceId)).toBe(true);

		const feed = await getFriendsFeed(bobId);
		expect(feed.listeningRoom.map((r) => r.trackName)).toContain('Radio');
		expect(feed.recentPlays.map((p) => p.trackName)).toContain('Slow Burn');
	});

	it('enforces release ownership and blocks loopback URLs on cover pinning', async () => {
		// Bob has never scrobbled aliceReleaseId -> 403
		await expect(
			pinCover({
				locals: {
					user: {
						actor: { id: bobId } as App.Locals['user'] extends infer U
							? U extends { actor: infer A }
								? A
								: never
							: never,
						account: { actorId: bobId } as App.Locals['user'] extends infer U
							? U extends { account: infer B }
								? B
								: never
							: never
					}
				},
				params: { id: aliceReleaseId },
				request: new Request('https://fediscrobble.snakepit.us/api/releases/x/cover', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ coverUrl: 'https://images.example.com/cover.jpg' })
				})
			} as Parameters<typeof pinCover>[0])
		).rejects.toMatchObject({ status: 403 });

		// Alice blocks localhost SSRF URL -> 400
		await expect(
			pinCover({
				locals: {
					user: {
						actor: { id: aliceId } as NonNullable<App.Locals['user']>['actor'],
						account: { actorId: aliceId } as NonNullable<App.Locals['user']>['account']
					}
				},
				params: { id: aliceReleaseId },
				request: new Request('https://fediscrobble.snakepit.us/api/releases/x/cover', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ coverUrl: 'http://127.0.0.1:8080/internal.png' })
				})
			} as Parameters<typeof pinCover>[0])
		).rejects.toMatchObject({ status: 400 });
	});
});
