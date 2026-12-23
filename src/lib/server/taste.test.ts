import { beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, releases, scrobbles } from './db/schema';
import * as metadata from './metadata';
import { backfillNormalizedArtistKeys, recordScrobble, recordScrobblesBatch } from './scrobble';
import {
	addRotationItem,
	computeTasteCompatibility,
	getActorMilestonesAndStreaks,
	type MilestonesAndStreaks
} from './taste';
import { GET as compareRoute } from '../../routes/api/v1/taste/compare/+server';
import { GET as rotationCollectionRoute } from '../../routes/users/[identifier]/rotation/+server';

let actorAId: string;
let actorBId: string;

beforeAll(async () => {
	const [a] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/tastea',
			handle: '@tastea@fediscrobble.app',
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
			uri: 'https://fediscrobble.app/users/tasteb',
			handle: '@tasteb@fediscrobble.app',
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
			url: new URL('https://fediscrobble.app/api/v1/taste/compare?a=tastea&b=tasteb&period=30d')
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
			url: new URL('https://fediscrobble.app/users/tastea/rotation')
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

	it('matches previous JS milestone/streak semantics across gaps, future timestamps, visibility, edition suffixes, punctuation-only artists, and recent discoveries', async () => {
		const [actor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/milestone_parity',
				handle: '@milestone_parity@fediscrobble.app',
				displayName: 'Milestone Parity',
				isLocal: true
			})
			.returning({ id: actors.id });

		const now = new Date('2026-06-15T15:00:00Z');
		const dayMs = 86_400_000;

		const insertDirectScrobble = async (input: {
			artistName: string;
			trackName: string;
			albumName?: string;
			releaseId?: string | null;
			visibility: 'public' | 'unlisted' | 'followers';
			listenedAt: Date;
		}) => {
			await db.insert(scrobbles).values({
				actorId: actor.id,
				releaseId: input.releaseId ?? null,
				trackName: input.trackName,
				artistName: input.artistName,
				albumName: input.albumName ?? '',
				normalizedArtistKey: metadata.normalizeKeyPart(input.artistName),
				normalizedTrackKey: metadata.normalizeTrackKey(input.artistName, input.trackName),
				visibility: input.visibility,
				listenedAt: input.listenedAt
			});
		};

		const [relA] = await db
			.insert(releases)
			.values({
				artistName: 'Miles Davis',
				albumName: 'Kind of Blue',
				normalizedKey: metadata.normalizeAlbumKey('Miles Davis', 'Kind of Blue')
			})
			.onConflictDoNothing()
			.returning({ id: releases.id });
		const [relB] = await db
			.insert(releases)
			.values({
				artistName: '!!!',
				albumName: 'Louden Up Now',
				normalizedKey: metadata.normalizeAlbumKey('!!!', 'Louden Up Now')
			})
			.onConflictDoNothing()
			.returning({ id: releases.id });

		const relAId =
			relA?.id ??
			(
				await db
					.select({ id: releases.id })
					.from(releases)
					.where(
						eq(releases.normalizedKey, metadata.normalizeAlbumKey('Miles Davis', 'Kind of Blue'))
					)
			)[0].id;
		const relBId =
			relB?.id ??
			(
				await db
					.select({ id: releases.id })
					.from(releases)
					.where(eq(releases.normalizedKey, metadata.normalizeAlbumKey('!!!', 'Louden Up Now')))
			)[0].id;

		// Older 4-day streak with a gap afterwards (days -20, -19, -18, -17)
		// Edition-suffixed artist should collapse with base artist name
		await insertDirectScrobble({
			artistName: 'Miles Davis (2013 Remaster)',
			trackName: 'So What',
			albumName: 'Kind of Blue',
			releaseId: relAId,
			visibility: 'public',
			listenedAt: new Date(now.getTime() - 20 * dayMs)
		});
		await insertDirectScrobble({
			artistName: 'Miles Davis',
			trackName: 'Freddie Freeloader',
			albumName: 'Kind of Blue',
			releaseId: relAId,
			visibility: 'unlisted',
			listenedAt: new Date(now.getTime() - 19 * dayMs)
		});
		await insertDirectScrobble({
			artistName: 'Miles Davis - Deluxe Edition',
			trackName: 'Blue in Green',
			albumName: 'Kind of Blue',
			releaseId: relAId,
			visibility: 'public',
			listenedAt: new Date(now.getTime() - 18 * dayMs)
		});
		await insertDirectScrobble({
			artistName: '!!!',
			trackName: 'Me and Giuliani Down by the School Yard',
			albumName: 'Louden Up Now',
			releaseId: relBId,
			visibility: 'public',
			listenedAt: new Date(now.getTime() - 17 * dayMs)
		});

		// Followers-only play bridges day -16 to extend followers-only longest streak to 5
		await insertDirectScrobble({
			artistName: 'Secret Follower Band',
			trackName: 'Hidden Gem',
			visibility: 'followers',
			listenedAt: new Date(now.getTime() - 16 * dayMs)
		});

		// Current 2-day streak ending yesterday (days -2 and -1) plus 6 recent new artists
		// (only top 5 newest should be returned)
		const recentArtists = [
			{ name: 'Recent One', offsetMs: 6 * dayMs },
			{ name: 'Recent Two', offsetMs: 5 * dayMs },
			{ name: 'Recent Three', offsetMs: 4 * dayMs },
			{ name: 'Recent Four', offsetMs: 2 * dayMs },
			{ name: 'Recent Five', offsetMs: 1 * dayMs + 3_600_000 },
			{ name: 'Recent Six', offsetMs: 1 * dayMs }
		];
		for (const item of recentArtists) {
			await insertDirectScrobble({
				artistName: item.name,
				trackName: `Track by ${item.name}`,
				visibility: 'public',
				listenedAt: new Date(now.getTime() - item.offsetMs)
			});
		}

		// Followers-only recent artist discovered 2 hours ago
		await insertDirectScrobble({
			artistName: 'Followers Fresh Artist',
			trackName: 'Private Debut',
			visibility: 'followers',
			listenedAt: new Date(now.getTime() - 2 * 3_600_000)
		});

		// Future-dated scrobble: excluded from activeDaysTotal/streaks, included in totals/uniqueArtists/recentNewArtists
		await insertDirectScrobble({
			artistName: 'Future Artist',
			trackName: 'Tomorrow Song',
			visibility: 'public',
			listenedAt: new Date(now.getTime() + 2 * dayMs)
		});

		// Reference JS oracle matching previous behavior
		const computeExpected = async (
			includeFollowersOnly: boolean,
			refNow: Date
		): Promise<Omit<MilestonesAndStreaks, 'badges'>> => {
			const allowed = includeFollowersOnly
				? new Set(['public', 'unlisted', 'followers'])
				: new Set(['public', 'unlisted']);
			const rows = (await db.select().from(scrobbles).where(eq(scrobbles.actorId, actor.id)))
				.filter((r) => allowed.has(r.visibility))
				.sort((a, b) => a.listenedAt.getTime() - b.listenedAt.getTime());

			const daySet = new Set<string>();
			const artistFirstSeen = new Map<string, { displayName: string; firstAt: Date }>();
			const albumSet = new Set<string>();
			const refNowMs = refNow.getTime();
			for (const row of rows) {
				if (row.listenedAt.getTime() <= refNowMs) {
					daySet.add(row.listenedAt.toISOString().slice(0, 10));
				}
				if (row.releaseId) albumSet.add(row.releaseId);
				const key = metadata.normalizeKeyPart(row.artistName);
				if (key && !artistFirstSeen.has(key)) {
					artistFirstSeen.set(key, { displayName: row.artistName, firstAt: row.listenedAt });
				}
			}
			const sortedDays = [...daySet].sort();
			const diffDays = (a: string, b: string) =>
				Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / dayMs);
			let longestStreakDays = 0;
			let run = 0;
			for (let i = 0; i < sortedDays.length; i++) {
				run = i === 0 || diffDays(sortedDays[i], sortedDays[i - 1]) !== 1 ? 1 : run + 1;
				if (run > longestStreakDays) longestStreakDays = run;
			}
			let currentStreakDays = 0;
			if (sortedDays.length > 0) {
				const gap = diffDays(refNow.toISOString().slice(0, 10), sortedDays[sortedDays.length - 1]);
				if (gap === 0 || gap === 1) {
					currentStreakDays = 1;
					for (let i = sortedDays.length - 1; i > 0; i--) {
						if (diffDays(sortedDays[i], sortedDays[i - 1]) === 1) currentStreakDays += 1;
						else break;
					}
				}
			}
			const weekAgo = refNowMs - 7 * dayMs;
			const recentNewArtists = [...artistFirstSeen.values()]
				.filter((v) => v.firstAt.getTime() >= weekAgo)
				.sort((a, b) => b.firstAt.getTime() - a.firstAt.getTime())
				.slice(0, 5)
				.map((v) => v.displayName);

			return {
				currentStreakDays,
				longestStreakDays,
				activeDaysTotal: sortedDays.length,
				uniqueArtists: artistFirstSeen.size,
				uniqueAlbums: albumSet.size,
				totalScrobbles: rows.length,
				recentNewArtists
			};
		};

		for (const includeFollowersOnly of [false, true]) {
			for (const refNow of [now, new Date(now.getTime() + 2 * dayMs)]) {
				const actual = await getActorMilestonesAndStreaks(actor.id, includeFollowersOnly, refNow);
				const expected = await computeExpected(includeFollowersOnly, refNow);
				expect({
					currentStreakDays: actual.currentStreakDays,
					longestStreakDays: actual.longestStreakDays,
					activeDaysTotal: actual.activeDaysTotal,
					uniqueArtists: actual.uniqueArtists,
					uniqueAlbums: actual.uniqueAlbums,
					totalScrobbles: actual.totalScrobbles,
					recentNewArtists: actual.recentNewArtists
				}).toEqual(expected);
			}
		}

		// Verify specific key properties directly
		const publicStats = await getActorMilestonesAndStreaks(actor.id, false, now);
		expect(publicStats.longestStreakDays).toBe(4);
		expect(publicStats.currentStreakDays).toBe(2);
		expect(publicStats.uniqueArtists).toBe(9); // Miles Davis (collapsed), !!!, 6 recent, 1 future
		expect(publicStats.uniqueAlbums).toBe(2);
		expect(publicStats.recentNewArtists).toHaveLength(5);
		expect(publicStats.recentNewArtists[0]).toBe('Future Artist');

		const followersStats = await getActorMilestonesAndStreaks(actor.id, true, now);
		expect(followersStats.longestStreakDays).toBe(5);
		expect(followersStats.currentStreakDays).toBe(3); // days -2, -1, 0 (2h ago)
		expect(followersStats.recentNewArtists).toContain('Followers Fresh Artist');
	});

	it('idempotently backfills normalized_artist_key for existing scrobbles', async () => {
		const [actor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/backfill_actor',
				handle: '@backfill_actor@fediscrobble.app',
				displayName: 'Backfill Actor',
				isLocal: true
			})
			.returning({ id: actors.id });

		const now = new Date('2026-06-10T12:00:00Z');
		await db.insert(scrobbles).values([
			{
				actorId: actor.id,
				trackName: 'Track 1',
				artistName: 'Björk (Remastered)',
				albumName: 'Homogenic',
				normalizedArtistKey: '',
				normalizedTrackKey: metadata.normalizeTrackKey('Björk (Remastered)', 'Track 1'),
				visibility: 'public',
				listenedAt: now
			},
			{
				actorId: actor.id,
				trackName: 'Track 2',
				artistName: '!!!',
				albumName: 'Myth Takes',
				normalizedArtistKey: '',
				normalizedTrackKey: metadata.normalizeTrackKey('!!!', 'Track 2'),
				visibility: 'public',
				listenedAt: new Date(now.getTime() - 60_000)
			}
		]);

		const firstRunUpdated = backfillNormalizedArtistKeys();
		expect(firstRunUpdated).toBeGreaterThanOrEqual(2);

		const rows = await db
			.select({
				artistName: scrobbles.artistName,
				normalizedArtistKey: scrobbles.normalizedArtistKey
			})
			.from(scrobbles)
			.where(eq(scrobbles.actorId, actor.id));
		for (const row of rows) {
			expect(row.normalizedArtistKey).toBe(metadata.normalizeKeyPart(row.artistName));
		}

		// Second run must be a no-op
		expect(backfillNormalizedArtistKeys()).toBe(0);
	});

	it('regression: aggregates milestones in SQL without hydrating all scrobble rows or calling normalizeKeyPart/Date.parse', async () => {
		const [actor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/sql_agg_regression',
				handle: '@sql_agg_regression@fediscrobble.app',
				displayName: 'SQL Agg Regression',
				isLocal: true
			})
			.returning({ id: actors.id });

		const now = new Date('2026-07-01T12:00:00Z');
		const batch = [];
		for (let i = 0; i < 120; i++) {
			const artistName = `Artist ${i % 10}`;
			const trackName = `Track ${i}`;
			batch.push({
				actorId: actor.id,
				trackName,
				artistName,
				albumName: '',
				normalizedArtistKey: metadata.normalizeKeyPart(artistName),
				normalizedTrackKey: metadata.normalizeTrackKey(artistName, trackName),
				visibility: 'public',
				// Spread across only 3 distinct UTC days
				listenedAt: new Date(now.getTime() - (i % 3) * 86_400_000 - i * 1000)
			});
		}
		await db.insert(scrobbles).values(batch);

		const normalizeSpy = vi.spyOn(metadata, 'normalizeKeyPart');
		const dateParseSpy = vi.spyOn(Date, 'parse');
		const dbSelectSpy = vi.spyOn(db, 'select');
		const dbAllSpy = vi.spyOn(db, 'all');

		try {
			const stats = await getActorMilestonesAndStreaks(actor.id, false, now);
			expect(stats.totalScrobbles).toBe(120);
			expect(stats.uniqueArtists).toBe(10);
			expect(stats.activeDaysTotal).toBe(3);
			expect(stats.currentStreakDays).toBe(3);

			expect(normalizeSpy).not.toHaveBeenCalled();
			expect(dateParseSpy).not.toHaveBeenCalled();
			// Must not run an unbounded db.select() over scrobbles
			expect(dbSelectSpy).not.toHaveBeenCalled();
			// Any db.all() call must only return aggregated distinct days (3 rows), never all 120 scrobbles
			for (const result of dbAllSpy.mock.results) {
				if (Array.isArray(result.value)) {
					expect(result.value.length).toBeLessThanOrEqual(3);
				}
			}
		} finally {
			normalizeSpy.mockRestore();
			dateParseSpy.mockRestore();
			dbSelectSpy.mockRestore();
			dbAllSpy.mockRestore();
		}
	});

	it('persists normalized_artist_key via recordScrobblesBatch for accurate SQL milestones', async () => {
		const [actor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/batch_milestone_actor',
				handle: '@batch_milestone_actor@fediscrobble.app',
				displayName: 'Batch Milestone Actor',
				isLocal: true
			})
			.returning({ id: actors.id });

		const now = new Date('2026-06-20T12:00:00Z');
		const dayMs = 86_400_000;
		const inputs = [
			{
				artistName: 'Miles Davis (Remastered)',
				trackName: 'So What',
				albumName: 'Kind of Blue',
				listenedAt: new Date(now.getTime() - 2 * dayMs),
				skipFederation: true,
				skipStream: true
			},
			{
				artistName: 'Miles Davis',
				trackName: 'Blue in Green',
				albumName: 'Kind of Blue',
				listenedAt: new Date(now.getTime() - 1 * dayMs),
				skipFederation: true,
				skipStream: true
			},
			{
				artistName: '!!!',
				trackName: 'Pardon My Freedom',
				albumName: 'Louden Up Now',
				listenedAt: now,
				skipFederation: true,
				skipStream: true
			}
		];

		const batchResult = await recordScrobblesBatch(actor.id, inputs);
		expect(batchResult.recorded).toBe(3);

		const storedRows = await db
			.select({
				artistName: scrobbles.artistName,
				normalizedArtistKey: scrobbles.normalizedArtistKey
			})
			.from(scrobbles)
			.where(eq(scrobbles.actorId, actor.id));
		expect(storedRows).toHaveLength(3);
		for (const row of storedRows) {
			expect(row.normalizedArtistKey).toBe(metadata.normalizeKeyPart(row.artistName));
		}

		const stats = await getActorMilestonesAndStreaks(actor.id, false, now);
		expect(stats.totalScrobbles).toBe(3);
		expect(stats.uniqueArtists).toBe(2); // Miles Davis (Remastered) collapses with Miles Davis
		expect(stats.activeDaysTotal).toBe(3);
		expect(stats.currentStreakDays).toBe(3);
		expect(stats.longestStreakDays).toBe(3);
	});
});
