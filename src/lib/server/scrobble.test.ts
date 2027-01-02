import { beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, fedifySqlite } from './db';
import {
	actors,
	localAccounts,
	obsessions,
	releases,
	scrobbles,
	systemMeta,
	trackFeedback,
	userTags
} from './db/schema';
import { generateScrobbleToken, hashScrobbleToken } from './auth';
import {
	BatchScrobbleError,
	DEFAULT_BATCH_CHUNK_SIZE,
	NORM_KEY_V2_META_KEY,
	getProfileStats,
	recordScrobble,
	recordScrobblesBatch,
	registerScrobbleFederationHook,
	registerScrobbleMirrorHook,
	runNormalizationV2Backfill,
	updateNowPlaying,
	updateScrobbleMetadata,
	type FederatedScrobblePayload
} from './scrobble';
import { subscribePublicListens, type PublicListenEvent } from './stream';
import * as metadataMod from './metadata';
import { normalizeAlbumKey, normalizeKeyPart, normalizeTrackKey } from './metadata';
import { GET as validateToken } from '../../routes/1/validate-token/+server';
import { POST as submitListens } from '../../routes/1/submit-listens/+server';
import { POST as plexWebhook } from '../../routes/api/webhooks/plex/+server';

let testActorId: string;
let testToken: string;

beforeAll(async () => {
	testToken = generateScrobbleToken();
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/testlistener',
			handle: '@testlistener@fediscrobble.app',
			displayName: 'Test Listener',
			isLocal: true
		})
		.returning({ id: actors.id });

	testActorId = actor.id;
	await db.insert(localAccounts).values({
		actorId: testActorId,
		username: 'testlistener',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@testlistener',
		accessToken: 'dummy',
		scrobbleTokenHash: hashScrobbleToken(testToken)
	});
});

describe('scrobble deduplication and stats', () => {
	it('deduplicates plays within +/-120 seconds', async () => {
		const t0 = new Date('2026-12-08T10:00:00Z');
		const first = await recordScrobble(testActorId, {
			artistName: 'Turnover',
			trackName: 'New Scream',
			albumName: 'Peripheral Vision',
			listenedAt: t0
		});
		expect(first.status).toBe('recorded');

		const dup = await recordScrobble(testActorId, {
			artistName: 'Turnover',
			trackName: 'New Scream (Remastered)',
			albumName: 'Peripheral Vision',
			listenedAt: new Date(t0.getTime() + 90_000)
		});
		expect(dup.status).toBe('duplicate');

		const later = await recordScrobble(testActorId, {
			artistName: 'Turnover',
			trackName: 'New Scream',
			albumName: 'Peripheral Vision',
			listenedAt: new Date(t0.getTime() + 180_000)
		});
		expect(later.status).toBe('recorded');

		// Short tracks (< 120s) scale dedup window down so back-to-back repeats are recorded
		const shortFirst = await recordScrobble(testActorId, {
			artistName: 'Napalm Death',
			trackName: 'You Suffer',
			durationMs: 30_000,
			listenedAt: new Date('2026-12-08T12:00:00Z')
		});
		expect(shortFirst.status).toBe('recorded');
		const shortRepeat = await recordScrobble(testActorId, {
			artistName: 'Napalm Death',
			trackName: 'You Suffer',
			durationMs: 30_000,
			listenedAt: new Date('2026-12-08T12:00:35Z')
		});
		expect(shortRepeat.status).toBe('recorded');
	});

	it('updates now playing and returns profile stats', async () => {
		await updateNowPlaying(testActorId, {
			artistName: 'Spiritbox',
			trackName: 'Circle With Me',
			albumName: 'Eternal Blue',
			durationMs: 233_000
		});

		const stats = await getProfileStats(testActorId, 'all');
		expect(stats.nowPlaying?.trackName).toBe('Circle With Me');
		expect(stats.totalScrobbles).toBeGreaterThanOrEqual(2);
		expect(stats.topAlbums[0]?.albumName).toBe('Peripheral Vision');
	});
});

describe('ListenBrainz v1 & Plex endpoints', () => {
	it('validates ListenBrainz tokens', async () => {
		const okReq = new Request('https://fediscrobble.app/1/validate-token', {
			headers: { Authorization: `Token ${testToken}` }
		});
		const okRes = await validateToken({
			request: okReq,
			url: new URL(okReq.url)
		} as Parameters<typeof validateToken>[0]);
		expect(okRes.status).toBe(200);
		const okBody = (await okRes.json()) as { valid: boolean; user_name: string };
		expect(okBody.valid).toBe(true);
		expect(okBody.user_name).toBe('testlistener');

		const badReq = new Request('https://fediscrobble.app/1/validate-token', {
			headers: { Authorization: 'Token invalid_token' }
		});
		const badRes = await validateToken({
			request: badReq,
			url: new URL(badReq.url)
		} as Parameters<typeof validateToken>[0]);
		expect(badRes.status).toBe(401);
	});

	it('accepts ListenBrainz playing_now and import submissions', async () => {
		const req = new Request('https://fediscrobble.app/1/submit-listens', {
			method: 'POST',
			headers: {
				Authorization: `Token ${testToken}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				listen_type: 'import',
				payload: [
					{
						listened_at: Math.floor(new Date('2026-12-07T20:00:00Z').getTime() / 1000),
						track_metadata: {
							artist_name: 'Bilmuri',
							track_name: 'EMPTYHANDED',
							release_name: 'AMERICAN MOTOR SPORTS',
							additional_info: { submission_client: 'Pano Scrobbler' }
						}
					},
					{
						listened_at: Math.floor(new Date('2026-12-07T20:00:30Z').getTime() / 1000),
						track_metadata: {
							artist_name: 'Bilmuri',
							track_name: 'EMPTYHANDED',
							release_name: 'AMERICAN MOTOR SPORTS'
						}
					}
				]
			})
		});

		const res = await submitListens({
			request: req,
			url: new URL(req.url)
		} as Parameters<typeof submitListens>[0]);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			status: string;
			accepted: number;
			skipped: number;
			recording_msid: string | null;
		};
		expect(body).toMatchObject({ status: 'ok', accepted: 1, skipped: 1 });
		expect(body.recording_msid).toBeTruthy();
	});

	it('handles Plex media.scrobble for tracks and ignores movies', async () => {
		const movieReq = new Request(`https://fediscrobble.app/api/webhooks/plex?token=${testToken}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				event: 'media.scrobble',
				Metadata: { type: 'movie', title: 'Alien' }
			})
		});
		const movieRes = await plexWebhook({
			request: movieReq,
			url: new URL(movieReq.url)
		} as Parameters<typeof plexWebhook>[0]);
		expect(movieRes.status).toBe(200);
		expect(await movieRes.json()).toEqual({ status: 'ignored', reason: 'not_a_track' });

		const trackReq = new Request(`https://fediscrobble.app/api/webhooks/plex?token=${testToken}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				event: 'media.scrobble',
				Metadata: {
					type: 'track',
					title: 'Square Hammer',
					grandparentTitle: 'Ghost',
					parentTitle: 'Popestar',
					duration: 239000
				}
			})
		});
		const trackRes = await plexWebhook({
			request: trackReq,
			url: new URL(trackReq.url)
		} as Parameters<typeof plexWebhook>[0]);
		expect(trackRes.status).toBe(200);
		expect(await trackRes.json()).toEqual({ status: 'ok', action: 'recorded' });

		// Shared/managed Plex user (owner: false) must be ignored by default
		const guestReq = new Request(`https://fediscrobble.app/api/webhooks/plex?token=${testToken}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				event: 'media.scrobble',
				owner: false,
				Account: { title: 'GuestUser' },
				Metadata: {
					type: 'track',
					title: 'Guest Song',
					grandparentTitle: 'Guest Artist',
					duration: 180000
				}
			})
		});
		const guestRes = await plexWebhook({
			request: guestReq,
			url: new URL(guestReq.url)
		} as Parameters<typeof plexWebhook>[0]);
		expect(await guestRes.json()).toEqual({ status: 'ignored', reason: 'not_server_owner' });

		// Verify actor row still intact
		const [acc] = await db
			.select()
			.from(localAccounts)
			.where(eq(localAccounts.actorId, testActorId));
		expect(acc.username).toBe('testlistener');
	});

	it('rejects invalid ListenBrainz import payloads before mutating the database', async () => {
		const beforeRows = await db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, testActorId));

		const badReq = new Request('https://fediscrobble.app/1/submit-listens', {
			method: 'POST',
			headers: {
				Authorization: `Token ${testToken}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				listen_type: 'import',
				payload: [
					{
						listened_at: Math.floor(new Date('2026-12-06T10:00:00Z').getTime() / 1000),
						track_metadata: {
							artist_name: 'Valid Artist',
							track_name: 'Should Not Be Inserted'
						}
					},
					{
						listened_at: Math.floor(new Date('2026-12-06T10:05:00Z').getTime() / 1000),
						track_metadata: {
							artist_name: '   ',
							track_name: 'Missing Artist'
						}
					}
				]
			})
		});

		const badRes = await submitListens({
			request: badReq,
			url: new URL(badReq.url)
		} as Parameters<typeof submitListens>[0]);
		expect(badRes.status).toBe(400);

		const afterRows = await db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, testActorId));
		expect(afterRows.length).toBe(beforeRows.length);
	});

	it('routes ListenBrainz import through chunked transactions and returns accepted, skipped, and recording_msid', async () => {
		const txSpy = vi.spyOn(db, 'transaction');
		try {
			const baseSec = Math.floor(new Date('2026-11-01T00:00:00Z').getTime() / 1000);
			const payload = Array.from({ length: 25 }, (_, i) => ({
				listened_at: baseSec + i * 300,
				track_metadata: {
					artist_name: 'Batch LB Artist',
					track_name: `Batch LB Track ${i}`,
					release_name: 'Batch LB Album'
				}
			}));
			// Add an intra-batch duplicate of item 0
			payload.push({
				listened_at: baseSec + 45,
				track_metadata: {
					artist_name: 'Batch LB Artist',
					track_name: 'Batch LB Track 0 (Remastered)',
					release_name: 'Batch LB Album'
				}
			});

			const req = new Request('https://fediscrobble.app/1/submit-listens', {
				method: 'POST',
				headers: {
					Authorization: `Token ${testToken}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ listen_type: 'import', payload })
			});

			const res = await submitListens({
				request: req,
				url: new URL(req.url)
			} as Parameters<typeof submitListens>[0]);
			expect(res.status).toBe(200);
			const body = (await res.json()) as {
				status: string;
				accepted: number;
				skipped: number;
				recording_msid: string | null;
			};
			expect(body).toMatchObject({ status: 'ok', accepted: 25, skipped: 1 });
			expect(body.recording_msid).toBeTruthy();
			expect(txSpy).toHaveBeenCalledTimes(Math.ceil(payload.length / DEFAULT_BATCH_CHUNK_SIZE));
		} finally {
			txSpy.mockRestore();
		}
	});
});

describe('chunked batch scrobble ingestion', () => {
	it('handles intra-batch dedup, cross-chunk dedup, short-track scaled dedup, and URI uniqueness', async () => {
		const baseMs = new Date('2026-10-01T10:00:00Z').getTime();
		const batch = await recordScrobblesBatch(
			testActorId,
			[
				// Row 0: base track
				{
					artistName: 'Batch Dedup Artist',
					trackName: 'Signal',
					albumName: 'Transmission',
					listenedAt: new Date(baseMs),
					skipFederation: true,
					skipStream: true
				},
				// Row 1: intra-chunk duplicate (within +/- 120s, edition suffix stripped)
				{
					artistName: 'Batch Dedup Artist',
					trackName: 'Signal (Deluxe)',
					albumName: 'Transmission',
					listenedAt: new Date(baseMs + 60_000),
					skipFederation: true,
					skipStream: true
				},
				// Row 2: short track play 1 (30s duration -> 24s dedup window)
				{
					artistName: 'Batch Short Band',
					trackName: 'Blink',
					durationMs: 30_000,
					listenedAt: new Date(baseMs + 300_000),
					skipFederation: true,
					skipStream: true
				},
				// Row 3 (chunk 2): cross-chunk duplicate of Row 0
				{
					artistName: 'Batch Dedup Artist',
					trackName: 'Signal',
					albumName: 'Transmission',
					listenedAt: new Date(baseMs + 90_000),
					skipFederation: true,
					skipStream: true
				},
				// Row 4 (chunk 2): short track repeat 35s later -> recorded because window is 24s
				{
					artistName: 'Batch Short Band',
					trackName: 'Blink',
					durationMs: 30_000,
					listenedAt: new Date(baseMs + 335_000),
					skipFederation: true,
					skipStream: true
				},
				// Row 5 (chunk 2): short track duplicate 10s later -> skipped because within 24s
				{
					artistName: 'Batch Short Band',
					trackName: 'Blink',
					durationMs: 30_000,
					listenedAt: new Date(baseMs + 345_000),
					skipFederation: true,
					skipStream: true
				},
				// Row 6 (chunk 3): apActivityUri & atprotoUri uniqueness
				{
					artistName: 'URI Artist',
					trackName: 'URI Track 1',
					listenedAt: new Date(baseMs + 600_000),
					apActivityUri: 'https://remote.example/activities/batch-1',
					atprotoUri: 'at://did:plc:batch/fm.teal.alpha.feed.play/1',
					skipFederation: true,
					skipStream: true
				},
				// Row 7 (chunk 3): duplicate by apActivityUri even with far timestamp
				{
					artistName: 'URI Artist',
					trackName: 'URI Track 2',
					listenedAt: new Date(baseMs + 900_000),
					apActivityUri: 'https://remote.example/activities/batch-1',
					skipFederation: true,
					skipStream: true
				},
				// Row 8 (chunk 3): duplicate by atprotoUri even with far timestamp
				{
					artistName: 'URI Artist',
					trackName: 'URI Track 3',
					listenedAt: new Date(baseMs + 1_200_000),
					atprotoUri: 'at://did:plc:batch/fm.teal.alpha.feed.play/1',
					skipFederation: true,
					skipStream: true
				}
			],
			{ chunkSize: 3 }
		);

		expect(batch.recorded).toBe(4);
		expect(batch.duplicates).toBe(5);
		expect(batch.results.map((r) => r.status)).toEqual([
			'recorded',
			'duplicate',
			'recorded',
			'duplicate',
			'recorded',
			'duplicate',
			'recorded',
			'duplicate',
			'duplicate'
		]);
		expect(batch.results[1]?.scrobbleId).toBe(batch.results[0]?.scrobbleId);
		expect(batch.results[3]?.scrobbleId).toBe(batch.results[0]?.scrobbleId);
		expect(batch.results[7]?.scrobbleId).toBe(batch.results[6]?.scrobbleId);
		expect(batch.results[8]?.scrobbleId).toBe(batch.results[6]?.scrobbleId);
	});

	it('reuses cached release lookups within a chunk and preserves release mbid backfill', async () => {
		const baseMs = new Date('2026-10-02T10:00:00Z').getTime();
		const mbid = '99999999-aaaa-bbbb-cccc-dddddddddddd';

		const batch = await recordScrobblesBatch(
			testActorId,
			[
				{
					artistName: 'Backfill Band',
					trackName: 'Track One',
					albumName: 'Backfill Album',
					releaseMbid: null,
					listenedAt: new Date(baseMs),
					skipFederation: true,
					skipStream: true
				},
				{
					artistName: 'Backfill Band',
					trackName: 'Track Two',
					albumName: 'Backfill Album',
					releaseMbid: mbid,
					listenedAt: new Date(baseMs + 300_000),
					skipFederation: true,
					skipStream: true
				}
			],
			{ chunkSize: 10 }
		);

		expect(batch.recorded).toBe(2);
		expect(batch.results[0]?.releaseId).toBeTruthy();
		expect(batch.results[0]?.releaseId).toBe(batch.results[1]?.releaseId);

		const [rel] = await db
			.select()
			.from(releases)
			.where(eq(releases.normalizedKey, normalizeAlbumKey('Backfill Band', 'Backfill Album')))
			.limit(1);
		expect(rel?.mbid).toBe(mbid);
	});

	it('executes at most Math.ceil(rows / chunkSize) transactions instead of one per row', async () => {
		const txSpy = vi.spyOn(db, 'transaction');
		try {
			const rowCount = 450;
			const chunkSize = 150;
			const baseMs = new Date('2026-09-01T00:00:00Z').getTime();
			const inputs = Array.from({ length: rowCount }, (_, i) => ({
				artistName: `TxCount Artist ${i % 10}`,
				albumName: `TxCount Album ${i % 20}`,
				trackName: `TxCount Track ${i}`,
				listenedAt: new Date(baseMs + i * 240_000),
				skipFederation: true,
				skipStream: true
			}));

			const batch = await recordScrobblesBatch(testActorId, inputs, { chunkSize });
			expect(batch.recorded).toBe(rowCount);
			expect(batch.duplicates).toBe(0);
			expect(txSpy).toHaveBeenCalledTimes(Math.ceil(rowCount / chunkSize));
		} finally {
			txSpy.mockRestore();
		}
	});

	it('reports row-level failure details and rolls back the chunk on database constraint errors', async () => {
		const nonexistentActorId = '00000000-0000-0000-0000-000000000000';
		let caught: unknown;
		try {
			await recordScrobblesBatch(nonexistentActorId, [
				{
					artistName: 'Ghost Artist',
					trackName: 'Ghost Track',
					listenedAt: new Date('2026-10-03T10:00:00Z'),
					skipFederation: true,
					skipStream: true
				}
			]);
		} catch (err) {
			caught = err;
		}

		expect(caught).toBeInstanceOf(BatchScrobbleError);
		const batchErr = caught as BatchScrobbleError;
		expect(batchErr.rowIndex).toBe(0);
		expect(batchErr.artistName).toBe('Ghost Artist');
		expect(batchErr.trackName).toBe('Ghost Track');
		expect(batchErr.message).toContain('row 0');
	});

	it('yields between chunks so concurrent live scrobbles and fedifySqlite writes succeed without SQLITE_BUSY', async () => {
		fedifySqlite.exec(
			'CREATE TABLE IF NOT EXISTS fedify_concurrency_test (id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL)'
		);

		const baseMs = new Date('2026-08-01T00:00:00Z').getTime();
		const inputs = Array.from({ length: 600 }, (_, i) => ({
			artistName: `Concurrent Artist ${i % 15}`,
			albumName: `Concurrent Album ${i % 30}`,
			trackName: `Concurrent Track ${i}`,
			listenedAt: new Date(baseMs + i * 240_000),
			skipFederation: true,
			skipStream: true
		}));

		let liveWriteCompletedBeforeBatchFinished = false;
		let batchFinished = false;

		const batchPromise = recordScrobblesBatch(testActorId, inputs, { chunkSize: 100 }).then(
			(res) => {
				batchFinished = true;
				return res;
			}
		);

		const concurrentPromise = (async () => {
			await new Promise<void>((resolve) => setImmediate(resolve));
			const liveRes = await recordScrobble(testActorId, {
				artistName: 'Live Interleaved Artist',
				trackName: 'Live Interleaved Track',
				listenedAt: new Date('2026-08-15T12:00:00Z'),
				skipFederation: true,
				skipStream: true
			});
			expect(liveRes.status).toBe('recorded');
			fedifySqlite.prepare('INSERT INTO fedify_concurrency_test (payload) VALUES (?)').run('ok');
			if (!batchFinished) {
				liveWriteCompletedBeforeBatchFinished = true;
			}
		})();

		const [batchResult] = await Promise.all([batchPromise, concurrentPromise]);
		expect(batchResult.recorded).toBe(600);
		expect(liveWriteCompletedBeforeBatchFinished).toBe(true);
	});

	it('aggregates topTracks by normalizedTrackKey and scopes stats across 7d, 30d, 90d, 180d, 1y, and all', async () => {
		const [periodActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/periodtester',
				handle: '@periodtester@fediscrobble.app',
				displayName: 'Period Tester',
				isLocal: true
			})
			.returning({ id: actors.id });

		const dayMs = 24 * 60 * 60 * 1000;
		const now = Date.now();

		// 2 plays in last 7d (same track with different casing/suffix -> merged by normalizedTrackKey)
		await recordScrobble(periodActor.id, {
			artistName: 'Alvvays',
			trackName: 'Pharmacist',
			albumName: 'Blue Rev',
			listenedAt: new Date(now - 2 * dayMs),
			skipFederation: true,
			skipStream: true
		});
		await recordScrobble(periodActor.id, {
			artistName: 'Alvvays',
			trackName: 'Pharmacist (Remastered)',
			albumName: 'Blue Rev',
			listenedAt: new Date(now - 1 * dayMs),
			skipFederation: true,
			skipStream: true
		});
		// 1 play 60 days ago (inside 90d, outside 30d)
		await recordScrobble(periodActor.id, {
			artistName: 'Japanese Breakfast',
			trackName: 'Be Sweet',
			albumName: 'Jubilee',
			listenedAt: new Date(now - 60 * dayMs),
			skipFederation: true,
			skipStream: true
		});
		// 1 play 120 days ago (inside 180d, outside 90d)
		await recordScrobble(periodActor.id, {
			artistName: 'Mitski',
			trackName: 'Your Best American Girl',
			albumName: 'Puberty 2',
			listenedAt: new Date(now - 120 * dayMs),
			skipFederation: true,
			skipStream: true
		});
		// 1 play 250 days ago (inside 1y, outside 180d)
		await recordScrobble(periodActor.id, {
			artistName: 'Beach House',
			trackName: 'Space Song',
			albumName: 'Depression Cherry',
			listenedAt: new Date(now - 250 * dayMs),
			skipFederation: true,
			skipStream: true
		});
		// 1 play 400 days ago (only in all)
		await recordScrobble(periodActor.id, {
			artistName: 'Slowdive',
			trackName: 'Alison',
			albumName: 'Souvlaki',
			listenedAt: new Date(now - 400 * dayMs),
			skipFederation: true,
			skipStream: true
		});

		const stats7d = await getProfileStats(periodActor.id, '7d');
		expect(stats7d.topTracks).toHaveLength(1);
		expect(stats7d.topTracks[0]?.trackName).toContain('Pharmacist');
		expect(stats7d.topTracks[0]?.artistName).toBe('Alvvays');
		expect(stats7d.topTracks[0]?.playCount).toBe(2);

		const stats30d = await getProfileStats(periodActor.id, '30d');
		expect(stats30d.topTracks.map((t) => t.artistName)).toEqual(['Alvvays']);

		const stats90d = await getProfileStats(periodActor.id, '90d');
		expect(stats90d.topTracks[0]?.artistName).toBe('Alvvays');
		expect(new Set(stats90d.topTracks.map((t) => t.artistName))).toEqual(
			new Set(['Alvvays', 'Japanese Breakfast'])
		);

		const stats180d = await getProfileStats(periodActor.id, '180d');
		expect(stats180d.topTracks[0]?.artistName).toBe('Alvvays');
		expect(new Set(stats180d.topTracks.map((t) => t.artistName))).toEqual(
			new Set(['Alvvays', 'Japanese Breakfast', 'Mitski'])
		);

		const stats1y = await getProfileStats(periodActor.id, '1y');
		expect(stats1y.topTracks[0]?.artistName).toBe('Alvvays');
		expect(new Set(stats1y.topTracks.map((t) => t.artistName))).toEqual(
			new Set(['Alvvays', 'Japanese Breakfast', 'Mitski', 'Beach House'])
		);

		const statsAll = await getProfileStats(periodActor.id, 'all');
		expect(statsAll.topTracks).toHaveLength(5);
		expect(statsAll.topTracks.map((t) => t.artistName)).toContain('Slowdive');
	});
});

describe('updateScrobbleMetadata', () => {
	it('updates track, artist, album, normalized keys, and releaseId while preserving timestamps and federation metadata', async () => {
		const artworkSpy = vi.spyOn(metadataMod, 'resolveReleaseArtwork').mockResolvedValue(undefined);
		const listenedAt = new Date('2026-11-05T14:22:00Z');
		const rec = await recordScrobble(testActorId, {
			artistName: 'Radiohed',
			trackName: 'Everything In Its Right Place (2000 Remaster)',
			albumName: 'Kid B',
			source: 'navidrome',
			visibility: 'followers',
			listenedAt,
			apActivityUri: 'https://fediscrobble.app/users/testlistener/listens/edit-preserve-test',
			atprotoUri: 'at://did:plc:testlistener/fm.teal.feed.play/edit-preserve-test',
			skipFederation: true,
			skipStream: true
		});
		expect(rec.status).toBe('recorded');
		artworkSpy.mockClear();

		const updated = updateScrobbleMetadata(testActorId, rec.scrobbleId!, {
			trackName: '  Everything In Its Right Place  ',
			artistName: '  Radiohead  ',
			albumName: '  Kid A  '
		});
		expect(updated.status).toBe('updated');
		if (updated.status !== 'updated') return;

		expect(updated.scrobble.trackName).toBe('Everything In Its Right Place');
		expect(updated.scrobble.artistName).toBe('Radiohead');
		expect(updated.scrobble.albumName).toBe('Kid A');
		expect(updated.scrobble.normalizedArtistKey).toBe(normalizeKeyPart('Radiohead'));
		expect(updated.scrobble.normalizedTrackKey).toBe(
			normalizeTrackKey('Radiohead', 'Everything In Its Right Place')
		);
		expect(updated.scrobble.releaseId).toBeTruthy();
		expect(updated.scrobble.releaseId).not.toBe(rec.releaseId);
		expect(artworkSpy).toHaveBeenCalledWith(updated.scrobble.releaseId, { force: false });

		const [row] = await db.select().from(scrobbles).where(eq(scrobbles.id, rec.scrobbleId!));
		expect(row.trackName).toBe('Everything In Its Right Place');
		expect(row.artistName).toBe('Radiohead');
		expect(row.albumName).toBe('Kid A');
		expect(row.releaseId).toBe(updated.scrobble.releaseId);
		expect(row.listenedAt.getTime()).toBe(listenedAt.getTime());
		expect(row.source).toBe('navidrome');
		expect(row.visibility).toBe('followers');
		expect(row.apActivityUri).toBe(
			'https://fediscrobble.app/users/testlistener/listens/edit-preserve-test'
		);
		expect(row.atprotoUri).toBe('at://did:plc:testlistener/fm.teal.feed.play/edit-preserve-test');

		const [linkedRelease] = await db
			.select()
			.from(releases)
			.where(eq(releases.id, updated.scrobble.releaseId!));
		expect(linkedRelease.normalizedKey).toBe(normalizeAlbumKey('Radiohead', 'Kid A'));

		// Clearing album sets albumName = '' and releaseId = null
		const cleared = updateScrobbleMetadata(testActorId, rec.scrobbleId!, {
			trackName: 'Everything In Its Right Place',
			artistName: 'Radiohead',
			albumName: '   '
		});
		expect(cleared.status).toBe('updated');
		if (cleared.status === 'updated') {
			expect(cleared.scrobble.albumName).toBe('');
			expect(cleared.scrobble.releaseId).toBeNull();
		}

		const [clearedRow] = await db.select().from(scrobbles).where(eq(scrobbles.id, rec.scrobbleId!));
		expect(clearedRow.albumName).toBe('');
		expect(clearedRow.releaseId).toBeNull();
		expect(clearedRow.listenedAt.getTime()).toBe(listenedAt.getTime());

		artworkSpy.mockRestore();
	});

	it('rejects invalid input, missing scrobbles, and non-owner edits', async () => {
		const rec = await recordScrobble(testActorId, {
			artistName: 'M83',
			trackName: 'Midnight City',
			albumName: "Hurry Up, We're Dreaming",
			listenedAt: new Date('2026-11-06T14:22:00Z'),
			skipFederation: true,
			skipStream: true
		});
		expect(rec.status).toBe('recorded');

		expect(
			updateScrobbleMetadata(testActorId, rec.scrobbleId!, {
				trackName: '   ',
				artistName: 'M83',
				albumName: ''
			})
		).toMatchObject({ status: 'invalid' });

		expect(
			updateScrobbleMetadata(testActorId, rec.scrobbleId!, {
				trackName: 'Midnight City',
				artistName: '',
				albumName: ''
			})
		).toMatchObject({ status: 'invalid' });

		expect(
			updateScrobbleMetadata(testActorId, rec.scrobbleId!, {
				trackName: 'x'.repeat(301),
				artistName: 'M83',
				albumName: ''
			})
		).toMatchObject({ status: 'invalid' });

		expect(
			updateScrobbleMetadata(testActorId, 'non-existent-id', {
				trackName: 'Midnight City',
				artistName: 'M83',
				albumName: ''
			})
		).toEqual({ status: 'not_found' });

		expect(
			updateScrobbleMetadata('different-actor-id', rec.scrobbleId!, {
				trackName: 'Midnight City',
				artistName: 'M83',
				albumName: ''
			})
		).toEqual({ status: 'forbidden' });
	});
});

describe('async federation, mirroring, and stream side effects', () => {
	it('dispatches federation asynchronously in recordScrobble, updates apActivityUri, and catches errors', async () => {
		const prevDisable = process.env.FEDISCROBBLE_DISABLE_FEDERATION;
		process.env.FEDISCROBBLE_DISABLE_FEDERATION = '0';

		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let settled = false;
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

		const restoreHook = registerScrobbleFederationHook(async (payload) => {
			await gate;
			settled = true;
			return `https://fediscrobble.app/users/testlistener/listens/${payload.scrobbleId}`;
		});

		try {
			const res = await recordScrobble(testActorId, {
				artistName: 'Async Band',
				trackName: 'Non Blocking Track',
				listenedAt: new Date('2026-06-01T10:00:00Z'),
				visibility: 'public'
			});
			expect(res.status).toBe('recorded');
			expect(settled).toBe(false);

			release();
			await vi.waitFor(async () => {
				const [row] = await db
					.select({ apActivityUri: scrobbles.apActivityUri })
					.from(scrobbles)
					.where(eq(scrobbles.id, res.scrobbleId!));
				expect(row?.apActivityUri).toBe(
					`https://fediscrobble.app/users/testlistener/listens/${res.scrobbleId}`
				);
			});

			// Errors in background federation must be caught and logged without failing storage
			const restoreFailing = registerScrobbleFederationHook(() =>
				Promise.reject(new Error('simulated federation outage'))
			);
			try {
				const res2 = await recordScrobble(testActorId, {
					artistName: 'Async Band',
					trackName: 'Error Resilient Track',
					listenedAt: new Date('2026-06-01T10:10:00Z'),
					visibility: 'public'
				});
				expect(res2.status).toBe('recorded');
				await vi.waitFor(() => {
					expect(errorSpy).toHaveBeenCalled();
				});
			} finally {
				restoreFailing();
			}
		} finally {
			release();
			errorSpy.mockRestore();
			restoreHook();
			if (prevDisable === undefined) {
				delete process.env.FEDISCROBBLE_DISABLE_FEDERATION;
			} else {
				process.env.FEDISCROBBLE_DISABLE_FEDERATION = prevDisable;
			}
		}
	});

	it('triggers federation, ATProto mirroring, and live stream in recordScrobblesBatch while honoring skip flags', async () => {
		const prevDisable = process.env.FEDISCROBBLE_DISABLE_FEDERATION;
		process.env.FEDISCROBBLE_DISABLE_FEDERATION = '0';

		const batchFedSpy = vi.fn((payloads: FederatedScrobblePayload[]) =>
			Promise.resolve(
				payloads.map((p) => ({
					scrobbleId: p.scrobbleId,
					apActivityUri: `https://fediscrobble.app/users/testlistener/listens/${p.scrobbleId}`
				}))
			)
		);
		const mirrorSpy = vi.fn((payload: FederatedScrobblePayload & { source: string }) => {
			void payload;
			return Promise.resolve();
		});
		const streamedEvents: PublicListenEvent[] = [];

		const restoreFed = registerScrobbleFederationHook(() => Promise.resolve(null), batchFedSpy);
		const restoreMirror = registerScrobbleMirrorHook(mirrorSpy);
		const unsubscribe = subscribePublicListens((ev) => streamedEvents.push(ev));

		try {
			const nowMs = Date.now();
			const batch = await recordScrobblesBatch(testActorId, [
				{
					artistName: 'Batch Effects Artist',
					trackName: 'Public Recent Track',
					albumName: 'Effects Album',
					listenedAt: new Date(nowMs - 60_000),
					source: 'audioscrobbler-2.0',
					visibility: 'public',
					skipFederation: false,
					skipStream: false
				},
				{
					artistName: 'Batch Effects Artist',
					trackName: 'Followers Recent Track',
					albumName: 'Effects Album',
					listenedAt: new Date(nowMs - 30_000),
					source: 'audioscrobbler-2.0',
					visibility: 'followers',
					skipFederation: false,
					skipStream: false
				},
				{
					artistName: 'Batch Effects Artist',
					trackName: 'Skipped Import Track',
					albumName: 'Effects Album',
					listenedAt: new Date(nowMs - 10_000),
					source: 'listenbrainz',
					visibility: 'public',
					skipFederation: true,
					skipStream: true
				}
			]);

			expect(batch.recorded).toBe(3);
			// Only the non-skipped public recent play should publish to live stream
			expect(streamedEvents.map((e) => e.track)).toEqual(['Public Recent Track']);

			await vi.waitFor(() => {
				expect(batchFedSpy).toHaveBeenCalledTimes(1);
				expect(batchFedSpy.mock.calls[0]?.[0]).toHaveLength(2);
				// Mirror only receives public non-atproto tracks with !skipFederation
				expect(mirrorSpy).toHaveBeenCalledTimes(1);
				expect(mirrorSpy.mock.calls[0]?.[0]?.trackName).toBe('Public Recent Track');
			});
		} finally {
			unsubscribe();
			restoreMirror();
			restoreFed();
			if (prevDisable === undefined) {
				delete process.env.FEDISCROBBLE_DISABLE_FEDERATION;
			} else {
				process.env.FEDISCROBBLE_DISABLE_FEDERATION = prevDisable;
			}
		}
	});

	it('allows 5s short-track repeat dedup floor and looks up known duration when omitted', async () => {
		const [shortActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/shorttrackb3',
				handle: '@shorttrackb3@fediscrobble.app',
				displayName: 'Short Track',
				isLocal: true
			})
			.returning({ id: actors.id });

		const t0 = Date.parse('2026-09-01T12:00:00Z');
		const first = await recordScrobble(shortActor.id, {
			artistName: 'Interlude Artist',
			trackName: 'Ten Second Sting',
			durationMs: 10_000,
			listenedAt: new Date(t0),
			skipFederation: true,
			skipStream: true
		});
		// 9s later with duration omitted: known duration 10s -> narrowed window 8s -> recorded as repeat!
		const second = await recordScrobble(shortActor.id, {
			artistName: 'Interlude Artist',
			trackName: 'Ten Second Sting',
			listenedAt: new Date(t0 + 9_000),
			skipFederation: true,
			skipStream: true
		});
		// 6s later: inside 8s window -> deduplicated!
		const third = await recordScrobble(shortActor.id, {
			artistName: 'Interlude Artist',
			trackName: 'Ten Second Sting',
			listenedAt: new Date(t0 + 15_000),
			skipFederation: true,
			skipStream: true
		});
		expect(first.status).toBe('recorded');
		expect(second.status).toBe('recorded');
		expect(third.status).toBe('duplicate');
	});

	it('migrates feedback, tags, and obsessions when editing the last scrobble of a track', async () => {
		const [migActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/entitymigb4',
				handle: '@entitymigb4@fediscrobble.app',
				displayName: 'Entity Migrator',
				isLocal: true
			})
			.returning({ id: actors.id });

		const rec = await recordScrobble(migActor.id, {
			artistName: 'Old Typo Band',
			trackName: 'Old Typo Song',
			albumName: 'Old Album',
			listenedAt: new Date('2026-08-01T10:00:00Z'),
			skipFederation: true,
			skipStream: true
		});
		const oldTrackKey = normalizeTrackKey('Old Typo Band', 'Old Typo Song');
		const oldArtistKey = normalizeKeyPart('Old Typo Band');
		await db.insert(trackFeedback).values({
			actorId: migActor.id,
			normalizedTrackKey: oldTrackKey,
			trackName: 'Old Typo Song',
			artistName: 'Old Typo Band',
			albumName: 'Old Album',
			recordingMsid: 'msid-old-typo',
			score: 1
		});
		await db.insert(userTags).values({
			actorId: migActor.id,
			entityType: 'artist',
			normalizedEntityKey: oldArtistKey,
			entityArtistName: 'Old Typo Band',
			entityName: 'Old Typo Band',
			tag: 'shoegaze',
			normalizedTag: 'shoegaze'
		});
		await db.insert(obsessions).values({
			actorId: migActor.id,
			trackName: 'Old Typo Song',
			artistName: 'Old Typo Band',
			albumName: 'Old Album',
			normalizedTrackKey: oldTrackKey,
			expiresAt: new Date(Date.now() + 86_400_000)
		});

		const edited = updateScrobbleMetadata(migActor.id, rec.scrobbleId!, {
			artistName: 'Fixed Band',
			trackName: 'Fixed Song',
			albumName: 'Fixed Album'
		});
		expect(edited.status).toBe('updated');

		const [fb] = await db
			.select()
			.from(trackFeedback)
			.where(eq(trackFeedback.actorId, migActor.id));
		expect(fb?.normalizedTrackKey).toBe(normalizeTrackKey('Fixed Band', 'Fixed Song'));
		expect(fb?.artistName).toBe('Fixed Band');

		const [tag] = await db.select().from(userTags).where(eq(userTags.actorId, migActor.id));
		expect(tag?.normalizedEntityKey).toBe(normalizeKeyPart('Fixed Band'));

		const [obs] = await db.select().from(obsessions).where(eq(obsessions.actorId, migActor.id));
		expect(obs?.normalizedTrackKey).toBe(normalizeTrackKey('Fixed Band', 'Fixed Song'));
	});

	it('runs normalization v2 backfill idempotently, merges colliding releases, and remaps albumArtist', async () => {
		const [bfActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/normv2actor',
				handle: '@normv2actor@fediscrobble.app',
				displayName: 'Norm V2',
				isLocal: true
			})
			.returning({ id: actors.id });

		await db.delete(systemMeta).where(eq(systemMeta.key, NORM_KEY_V2_META_KEY));
		const [relWinner] = await db
			.insert(releases)
			.values({
				artistName: 'Norm Band',
				albumName: 'Colliding LP (Remastered)',
				normalizedKey: 'legacy-key-rel-1',
				coverUrl: 'https://example.com/norm-cover.jpg'
			})
			.returning();
		const [relLoser] = await db
			.insert(releases)
			.values({
				artistName: 'Norm Band',
				albumName: 'Colliding LP',
				normalizedKey: 'legacy-key-rel-2',
				mbid: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
			})
			.returning();

		await db.insert(scrobbles).values({
			actorId: bfActor.id,
			releaseId: relLoser.id,
			artistName: 'Guest Artist',
			trackName: 'Norm Song',
			albumName: 'Colliding LP',
			albumArtist: 'Comp Host',
			normalizedArtistKey: 'legacy-artist',
			normalizedTrackKey: 'legacy-track',
			listenedAt: new Date('2026-07-01T12:00:00Z'),
			source: 'manual',
			visibility: 'public'
		});
		await db.insert(trackFeedback).values([
			{
				actorId: bfActor.id,
				normalizedTrackKey: 'legacy-fb-1',
				trackName: 'Song （Remastered）',
				artistName: 'Norm Band',
				recordingMsid: 'msid-1',
				score: 0
			},
			{
				actorId: bfActor.id,
				normalizedTrackKey: 'legacy-fb-2',
				trackName: 'Song',
				artistName: 'Norm Band',
				recordingMsid: 'msid-2',
				score: 1
			}
		]);

		const first = runNormalizationV2Backfill();
		expect(first.ran).toBe(true);
		expect(first.releasesMerged).toBeGreaterThanOrEqual(1);
		expect(first.scrobblesUpdated).toBeGreaterThanOrEqual(1);
		expect(first.feedbackUpdated).toBeGreaterThanOrEqual(1);

		// Surviving release retains both coverUrl and mbid
		const [mergedRel] = await db.select().from(releases).where(eq(releases.id, relWinner.id));
		expect(mergedRel?.coverUrl).toBe('https://example.com/norm-cover.jpg');
		expect(mergedRel?.mbid).toBe('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');

		// Scrobble remapped to albumArtist release and normalized v2 keys
		const [scrob] = await db.select().from(scrobbles).where(eq(scrobbles.actorId, bfActor.id));
		expect(scrob?.normalizedArtistKey).toBe(normalizeKeyPart('Guest Artist'));
		expect(scrob?.normalizedTrackKey).toBe(normalizeTrackKey('Guest Artist', 'Norm Song'));
		const [compRel] = await db.select().from(releases).where(eq(releases.id, scrob.releaseId!));
		expect(compRel?.artistName).toBe('Comp Host');

		// Feedback collision kept higher score (1)
		const fbs = await db.select().from(trackFeedback).where(eq(trackFeedback.actorId, bfActor.id));
		expect(fbs).toHaveLength(1);
		expect(fbs[0]?.score).toBe(1);

		// Second run is a no-op
		const second = runNormalizationV2Backfill();
		expect(second.ran).toBe(false);
	});
});
