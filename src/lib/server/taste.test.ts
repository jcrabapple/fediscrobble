import { beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { recordScrobble } from './scrobble';
import { addRotationItem, computeTasteCompatibility, getActorMilestonesAndStreaks } from './taste';
import { GET as compareRoute } from '../../routes/api/v1/taste/compare/+server';
import { GET as rotationCollectionRoute } from '../../routes/users/[identifier]/rotation/+server';

let actorAId: string;
let actorBId: string;

beforeAll(async () => {
	const [a] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.snakepit.us/users/tastea',
			handle: '@tastea@fediscrobble.snakepit.us',
			displayName: 'Taste A',
			isLocal: true
		})
		.returning({ id: actors.id });
	actorAId = a.id;
	await db.insert(localAccounts).values({
		actorId: actorAId,
		username: 'tastea',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@tastea',
		accessToken: 'tok_ta'
	});

	const [b] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.snakepit.us/users/tasteb',
			handle: '@tasteb@fediscrobble.snakepit.us',
			displayName: 'Taste B',
			isLocal: true
		})
		.returning({ id: actors.id });
	actorBId = b.id;
	await db.insert(localAccounts).values({
		actorId: actorBId,
		username: 'tasteb',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@tasteb',
		accessToken: 'tok_tb'
	});

	const now = Date.now();
	const dayMs = 86_400_000;

	// A listens over 4 consecutive days to build a 4-day streak
	await recordScrobble(actorAId, {
		artistName: 'Alvvays',
		trackName: 'Archie, Marry Me',
		albumName: 'Alvvays',
		listenedAt: new Date(now - 3 * dayMs),
		visibility: 'public',
		skipFederation: true
	});
	await recordScrobble(actorAId, {
		artistName: 'Alvvays',
		trackName: 'Pharmacist',
		albumName: 'Blue Rev',
		listenedAt: new Date(now - 2 * dayMs),
		visibility: 'public',
		skipFederation: true
	});
	await recordScrobble(actorAId, {
		artistName: 'Turnstile',
		trackName: 'Mystery',
		albumName: 'GLOW ON',
		listenedAt: new Date(now - 1 * dayMs),
		visibility: 'public',
		skipFederation: true
	});
	await recordScrobble(actorAId, {
		artistName: 'Turnstile',
		trackName: 'Holiday',
		albumName: 'GLOW ON',
		listenedAt: new Date(now - 10_000),
		visibility: 'public',
		skipFederation: true
	});

	// B shares Turnstile + Alvvays and also listens to Khruangbin (recommendation for A)
	await recordScrobble(actorBId, {
		artistName: 'Turnstile',
		trackName: 'Mystery',
		albumName: 'GLOW ON',
		listenedAt: new Date(now - 30_000),
		visibility: 'public',
		skipFederation: true
	});
	await recordScrobble(actorBId, {
		artistName: 'Khruangbin',
		trackName: 'Time (You and I)',
		albumName: 'Mordechai',
		listenedAt: new Date(now - 20_000),
		visibility: 'public',
		skipFederation: true
	});
	await recordScrobble(actorBId, {
		artistName: 'Secret Only Artist',
		trackName: 'Hidden Track',
		albumName: 'Secret Vault',
		listenedAt: new Date(now - 15_000),
		visibility: 'followers',
		skipFederation: true
	});
});

describe('Taste Compatibility, Milestones/Streaks, and Current Rotation crate', () => {
	it('computes compatibility score, shared artists/albums, and recommendations', async () => {
		const cmp = await computeTasteCompatibility(actorAId, actorBId, { period: '30d' });
		expect(cmp).not.toBeNull();
		expect(cmp!.score).toBeGreaterThan(20);
		expect(cmp!.sharedArtists.map((a) => a.artistName)).toContain('Turnstile');
		expect(cmp!.sharedAlbums.map((a) => a.albumName)).toContain('GLOW ON');
		expect(cmp!.recommendationsForA.map((r) => r.artistName)).toContain('Khruangbin');
		// Followers-only plays must not leak into recommendations
		expect(cmp!.recommendationsForA.map((r) => r.artistName)).not.toContain('Secret Only Artist');
	});

	it('serves CORS taste comparison at GET /api/v1/taste/compare', async () => {
		const res = await compareRoute({
			locals: { user: null },
			url: new URL(
				'https://fediscrobble.snakepit.us/api/v1/taste/compare?a=tastea&b=tasteb&period=30d'
			)
		} as Parameters<typeof compareRoute>[0]);

		expect(res.status).toBe(200);
		expect(res.headers.get('access-control-allow-origin')).toBe('*');
		const body = (await res.json()) as { score: number; label: string };
		expect(body.score).toBeGreaterThan(0);
		expect(body.label).toBeTruthy();
	});

	it('computes multi-day listening streaks and milestone badges', async () => {
		const stats = await getActorMilestonesAndStreaks(actorAId, false);
		expect(stats.currentStreakDays).toBe(4);
		expect(stats.longestStreakDays).toBe(4);
		expect(stats.uniqueArtists).toBe(2);
		expect(stats.badges.map((b) => b.id)).toContain('streak-3');
		expect(stats.badges.map((b) => b.id)).toContain('new-artist');
	});

	it('stores Current Rotation crate items and serves an ActivityStreams OrderedCollection', async () => {
		await addRotationItem(actorAId, {
			artistName: 'Turnstile',
			albumName: 'GLOW ON',
			note: 'Non-stop energy'
		});

		const res = await rotationCollectionRoute({
			params: { identifier: 'tastea' },
			url: new URL('https://fediscrobble.snakepit.us/users/tastea/rotation')
		} as Parameters<typeof rotationCollectionRoute>[0]);

		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('application/activity+json');
		expect(res.headers.get('access-control-allow-origin')).toBe('*');
		const col = (await res.json()) as {
			type: string;
			totalItems: number;
			orderedItems: Array<{ name: string; content?: string }>;
		};
		expect(col.type).toBe('OrderedCollection');
		expect(col.totalItems).toBe(1);
		expect(col.orderedItems[0]?.name).toBe('GLOW ON');
		expect(col.orderedItems[0]?.content).toBe('Non-stop energy');
	});
});
