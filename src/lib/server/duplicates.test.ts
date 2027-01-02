import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, releases, scrobbles } from './db/schema';
import { normalizeKeyPart, normalizeTrackKey } from './metadata';
import {
	getProfileStats,
	registerScrobbleDeleteFederationHook,
	registerScrobbleDeleteMirrorHook,
	registerScrobbleEditFederationHook,
	registerScrobbleEditMirrorHook,
	type FederatedScrobblePayload
} from './scrobble';
import {
	computeMetadataScore,
	mergeAndCleanDuplicates,
	scanDuplicateScrobbles
} from './duplicates';
import { GET as getDuplicatesApi } from '../../routes/api/scrobbles/duplicates/+server';
import { POST as postMergeCleanApi } from '../../routes/api/scrobbles/duplicates/merge-clean/+server';

let actorId: string;
let otherActorId: string;
let releaseId: string;

function insertRawScrobble(
	targetActorId: string,
	fields: {
		id?: string;
		trackName: string;
		artistName: string;
		albumName?: string;
		albumArtist?: string | null;
		recordingMbid?: string | null;
		trackMbId?: string | null;
		artistMbidsJson?: string | null;
		isrc?: string | null;
		originUrl?: string | null;
		durationMs?: number | null;
		releaseId?: string | null;
		source?: string;
		listenedAt: Date;
		apActivityUri?: string | null;
		atprotoUri?: string | null;
		atprotoAlphaUri?: string | null;
	}
): string {
	const id = fields.id ?? crypto.randomUUID();
	db.insert(scrobbles)
		.values({
			id,
			actorId: targetActorId,
			trackName: fields.trackName,
			artistName: fields.artistName,
			albumName: fields.albumName ?? '',
			normalizedArtistKey: normalizeKeyPart(fields.artistName),
			normalizedTrackKey: normalizeTrackKey(fields.artistName, fields.trackName),
			albumArtist: fields.albumArtist ?? null,
			recordingMbid: fields.recordingMbid ?? null,
			trackMbId: fields.trackMbId ?? null,
			artistMbidsJson: fields.artistMbidsJson ?? null,
			isrc: fields.isrc ?? null,
			originUrl: fields.originUrl ?? null,
			durationMs: fields.durationMs ?? null,
			releaseId: fields.releaseId ?? null,
			source: fields.source ?? 'listenbrainz',
			visibility: 'public',
			listenedAt: fields.listenedAt,
			apActivityUri: fields.apActivityUri ?? null,
			atprotoUri: fields.atprotoUri ?? null,
			atprotoAlphaUri: fields.atprotoAlphaUri ?? null
		})
		.run();
	return id;
}

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/dupcleanuser',
			handle: '@dupcleanuser@fediscrobble.app',
			displayName: 'Duplicate Cleaner',
			isLocal: true
		})
		.returning({ id: actors.id });
	actorId = actor.id;

	await db.insert(localAccounts).values({
		actorId,
		username: 'dupcleanuser',
		instanceDomain: 'mastodon.social',
		mastodonActorUri: 'https://mastodon.social/@dupcleanuser',
		accessToken: 'dummy-dup'
	});

	const [other] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/otherdupuser',
			handle: '@otherdupuser@fediscrobble.app',
			displayName: 'Other User',
			isLocal: true
		})
		.returning({ id: actors.id });
	otherActorId = other.id;

	const [rel] = await db
		.insert(releases)
		.values({
			mbid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
			artistName: 'Radiohead',
			albumName: 'Kid A',
			normalizedKey: 'radiohead::kid a::dup-test',
			coverUrl: 'https://example.com/kid-a.jpg'
		})
		.returning({ id: releases.id });
	releaseId = rel.id;
});

describe('duplicate scanner and merge-clean workflow', () => {
	it('groups duplicates by recordingMbid, isrc, or normalizedTrackKey within the selected window', () => {
		const base = new Date('2025-10-01T12:00:00Z').getTime();

		// Pair 1: matches via recordingMbid despite different track titles, 2m 30s apart (only found in 5m+)
		const mbid = '11111111-2222-4333-8444-555555555555';
		const p1a = insertRawScrobble(actorId, {
			trackName: 'Everything In Its Right Place',
			artistName: 'Radiohead',
			albumName: 'Kid A',
			recordingMbid: mbid,
			listenedAt: new Date(base)
		});
		const p1b = insertRawScrobble(actorId, {
			trackName: 'Everything In Its Right Place (Live)',
			artistName: 'Radiohead',
			recordingMbid: mbid,
			originUrl: 'https://open.spotify.com/track/eiirp',
			listenedAt: new Date(base + 150_000)
		});

		// Pair 2: matches via ISRC within 90s
		const p2a = insertRawScrobble(actorId, {
			trackName: 'Bizarre Love Triangle',
			artistName: 'New Order',
			isrc: 'GBBKS8600001',
			listenedAt: new Date(base + 3_600_000)
		});
		const p2b = insertRawScrobble(actorId, {
			trackName: 'Bizarre Love Triangle (Extended Dance Mix)',
			artistName: 'New Order',
			albumName: 'Brotherhood',
			isrc: 'gbbks8600001',
			listenedAt: new Date(base + 3_690_000)
		});

		// Pair 3: matches via normalizedTrackKey within 60s
		const p3a = insertRawScrobble(actorId, {
			trackName: 'Windowlicker',
			artistName: 'Aphex Twin',
			listenedAt: new Date(base + 7_200_000)
		});
		const p3b = insertRawScrobble(actorId, {
			trackName: 'Windowlicker (Remastered)',
			artistName: 'Aphex Twin',
			albumName: 'Windowlicker EP',
			recordingMbid: '99999999-2222-4333-8444-555555555555',
			listenedAt: new Date(base + 7_260_000)
		});

		// Default 120s window finds Pair 2 and Pair 3, not Pair 1 (150s apart)
		const scan120 = scanDuplicateScrobbles(actorId, { windowSeconds: 120 });
		const ids120 = scan120.clusters.map((c) => c.plays.map((p) => p.id).sort());
		expect(ids120).toContainEqual([p2a, p2b].sort());
		expect(ids120).toContainEqual([p3a, p3b].sort());
		expect(ids120).not.toContainEqual([p1a, p1b].sort());

		// 5m (300s) window finds all three pairs
		const scan300 = scanDuplicateScrobbles(actorId, { windowSeconds: 300 });
		const ids300 = scan300.clusters.map((c) => c.plays.map((p) => p.id).sort());
		expect(ids300).toContainEqual([p1a, p1b].sort());
		expect(ids300).toContainEqual([p2a, p2b].sort());
		expect(ids300).toContainEqual([p3a, p3b].sort());

		// Suggested keeper picks richest metadata play
		const pair3Cluster = scan300.clusters.find((c) => c.plays.some((p) => p.id === p3b));
		expect(pair3Cluster?.suggestedKeeperId).toBe(p3b);
		expect(pair3Cluster?.matchReasons).toContain('normalizedTrackKey');

		const pair2Cluster = scan300.clusters.find((c) => c.plays.some((p) => p.id === p2b));
		expect(pair2Cluster?.suggestedKeeperId).toBe(p2b);
		expect(pair2Cluster?.matchReasons).toContain('isrc');
	});

	it('paginates across small page limits without splitting clusters straddling page boundaries', () => {
		const [pagedActor] = db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/pageddup',
				handle: '@pageddup@fediscrobble.app',
				displayName: 'Paged User',
				isLocal: true
			})
			.returning({ id: actors.id })
			.all();

		const t0 = new Date('2025-11-01T10:00:00Z').getTime();
		// 5 rows newest-first: row 1 (standalone), rows 2 & 3 (duplicate pair straddling limit=2), row 4 (standalone)
		insertRawScrobble(pagedActor.id, {
			trackName: 'Old Track',
			artistName: 'Artist A',
			listenedAt: new Date(t0)
		});
		const dupOlder = insertRawScrobble(pagedActor.id, {
			trackName: 'Boundary Song',
			artistName: 'Artist B',
			listenedAt: new Date(t0 + 1_000_000)
		});
		const dupNewer = insertRawScrobble(pagedActor.id, {
			trackName: 'Boundary Song',
			artistName: 'Artist B',
			albumName: 'Boundary Album',
			listenedAt: new Date(t0 + 1_040_000)
		});
		insertRawScrobble(pagedActor.id, {
			trackName: 'Newest Track',
			artistName: 'Artist C',
			listenedAt: new Date(t0 + 2_000_000)
		});

		const page1 = scanDuplicateScrobbles(pagedActor.id, { windowSeconds: 120, limit: 2 });
		expect(page1.totalScrobbles).toBe(4);
		// Boundary extension pulled dupOlder into page 1 so the pair is not split
		expect(page1.clusters).toHaveLength(1);
		expect(page1.clusters[0].plays.map((p) => p.id).sort()).toEqual([dupOlder, dupNewer].sort());
		expect(page1.hasMore).toBe(true);
		expect(page1.nextCursor).toBeTruthy();

		const page2 = scanDuplicateScrobbles(pagedActor.id, {
			windowSeconds: 120,
			limit: 2,
			cursor: page1.nextCursor
		});
		expect(page2.clusters).toHaveLength(0);
		expect(page2.hasMore).toBe(false);
		expect(page1.scannedCount + page2.scannedCount).toBe(4);
	});

	it('merges only blank fields onto kept row, never overwrites existing fields, and dispatches edit + delete sync hooks', async () => {
		const [mergeActor] = db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/mergehookuser',
				handle: '@mergehookuser@fediscrobble.app',
				displayName: 'Merge Hook User',
				isLocal: true
			})
			.returning({ id: actors.id })
			.all();

		const t0 = new Date('2025-12-01T18:00:00Z').getTime();
		const keepId = insertRawScrobble(mergeActor.id, {
			trackName: 'Idioteque',
			artistName: 'Radiohead',
			albumName: 'Kid A',
			recordingMbid: '22222222-2222-4222-8222-222222222222',
			apActivityUri: 'https://fediscrobble.app/activities/keep-1',
			atprotoUri: 'at://did:plc:abc/fm.teal.alpha.feed.play/keep1',
			listenedAt: new Date(t0)
		});
		const deleteId = insertRawScrobble(mergeActor.id, {
			trackName: 'Idioteque',
			artistName: 'Radiohead',
			albumName: 'Kid A (2021 Reissue)', // Must NOT overwrite keeper's 'Kid A'
			albumArtist: 'Radiohead',
			isrc: 'GBAYE0000128',
			originUrl: 'https://open.spotify.com/track/idioteque',
			durationMs: 309_000,
			releaseId,
			artistMbidsJson: JSON.stringify([
				{ name: 'Radiohead', mbid: 'a74b1b7f-71a5-4011-9441-d0b5e4122711' }
			]),
			apActivityUri: 'https://fediscrobble.app/activities/del-1',
			atprotoUri: 'at://did:plc:abc/fm.teal.alpha.feed.play/del1',
			atprotoAlphaUri: 'at://did:plc:abc/fm.teal.alpha.feed.play/del1-alpha',
			listenedAt: new Date(t0 + 45_000)
		});

		const statsBefore = await getProfileStats(mergeActor.id);
		expect(statsBefore.totalScrobbles).toBe(2);

		const editFedCalls: FederatedScrobblePayload[] = [];
		const editMirCalls: FederatedScrobblePayload[] = [];
		const delFedCalls: Array<{
			actorId: string;
			apActivityUri?: string | null;
			atprotoUri?: string | null;
			atprotoAlphaUri?: string | null;
			visibility: string;
		}> = [];
		const delMirCalls: Array<{
			actorId: string;
			apActivityUri?: string | null;
			atprotoUri?: string | null;
			atprotoAlphaUri?: string | null;
			visibility: string;
		}> = [];

		const unregEditFed = registerScrobbleEditFederationHook((p) => {
			editFedCalls.push(p);
			return Promise.resolve();
		});
		const unregEditMir = registerScrobbleEditMirrorHook((p) => {
			editMirCalls.push(p);
			return Promise.resolve();
		});
		const unregDelFed = registerScrobbleDeleteFederationHook((p) => {
			delFedCalls.push(p);
			return Promise.resolve();
		});
		const unregDelMir = registerScrobbleDeleteMirrorHook((p) => {
			delMirCalls.push(p);
			return Promise.resolve();
		});

		const prevDisableFed = process.env.FEDISCROBBLE_DISABLE_FEDERATION;
		process.env.FEDISCROBBLE_DISABLE_FEDERATION = '0';

		try {
			const res = mergeAndCleanDuplicates(mergeActor.id, {
				mergeMetadata: true,
				clusters: [{ keep_id: keepId, delete_ids: [deleteId] }]
			});

			expect(res).toEqual({
				status: 'ok',
				deleted: 1,
				merged: 1,
				mergedFields: 6
			});

			// Wait a microtask tick for async fire-and-forget hooks
			await new Promise((r) => setTimeout(r, 20));

			const keptRow = db.select().from(scrobbles).where(eq(scrobbles.id, keepId)).get();
			expect(keptRow).toBeTruthy();
			expect(keptRow?.albumName).toBe('Kid A'); // Preserved, not overwritten!
			expect(keptRow?.albumArtist).toBe('Radiohead');
			expect(keptRow?.isrc).toBe('GBAYE0000128');
			expect(keptRow?.originUrl).toBe('https://open.spotify.com/track/idioteque');
			expect(keptRow?.durationMs).toBe(309_000);
			expect(keptRow?.releaseId).toBe(releaseId);
			expect(keptRow?.artistMbidsJson).toContain('a74b1b7f-71a5-4011-9441-d0b5e4122711');

			const deletedRow = db.select().from(scrobbles).where(eq(scrobbles.id, deleteId)).get();
			expect(deletedRow).toBeUndefined();

			// Edit sync hooks fired for merged keeper
			expect(editFedCalls).toHaveLength(1);
			expect(editFedCalls[0].scrobbleId).toBe(keepId);
			expect(editFedCalls[0].originUrl).toBe('https://open.spotify.com/track/idioteque');
			expect(editMirCalls).toHaveLength(1);
			expect(editMirCalls[0].scrobbleId).toBe(keepId);

			// Delete sync hooks fired for deleted duplicate including atprotoAlphaUri
			expect(delFedCalls).toHaveLength(1);
			expect(delFedCalls[0].apActivityUri).toBe('https://fediscrobble.app/activities/del-1');
			expect(delMirCalls).toHaveLength(1);
			expect(delMirCalls[0].atprotoUri).toBe('at://did:plc:abc/fm.teal.alpha.feed.play/del1');
			expect(delMirCalls[0].atprotoAlphaUri).toBe(
				'at://did:plc:abc/fm.teal.alpha.feed.play/del1-alpha'
			);

			const statsAfter = await getProfileStats(mergeActor.id);
			expect(statsAfter.totalScrobbles).toBe(1);
		} finally {
			process.env.FEDISCROBBLE_DISABLE_FEDERATION = prevDisableFed;
			unregEditFed();
			unregEditMir();
			unregDelFed();
			unregDelMir();
		}
	});

	it('enforces 200-row batch cap, prevents keep/delete overlap, and isolates actorId', () => {
		const tooManyDeletes = Array.from({ length: 201 }, (_, i) => `id-${i}`);
		const capRes = mergeAndCleanDuplicates(actorId, {
			clusters: [{ keep_id: 'keep-x', delete_ids: tooManyDeletes }]
		});
		expect(capRes.status).toBe('invalid');

		const overlapRes = mergeAndCleanDuplicates(actorId, {
			clusters: [{ keep_id: 'same-id', delete_ids: ['same-id'] }]
		});
		expect(overlapRes.status).toBe('invalid');

		const tooManyClusters = Array.from({ length: 201 }, (_, i) => ({
			keep_id: `keep-${i}`,
			delete_ids: [`del-${i}`]
		}));
		const clusterCapRes = mergeAndCleanDuplicates(actorId, { clusters: tooManyClusters });
		expect(clusterCapRes.status).toBe('invalid');

		const dupKeepRes = mergeAndCleanDuplicates(actorId, {
			clusters: [
				{ keep_id: 'keep-dup', delete_ids: ['del-1'] },
				{ keep_id: 'keep-dup', delete_ids: ['del-2'] }
			]
		});
		expect(dupKeepRes.status).toBe('invalid');

		const dupDelRes = mergeAndCleanDuplicates(actorId, {
			clusters: [
				{ keep_id: 'keep-1', delete_ids: ['del-shared'] },
				{ keep_id: 'keep-2', delete_ids: ['del-shared'] }
			]
		});
		expect(dupDelRes.status).toBe('invalid');

		// Cross-actor isolation: otherActorId's scrobbles cannot be touched by actorId
		const otherKeep = insertRawScrobble(otherActorId, {
			trackName: 'Private Track',
			artistName: 'Private Artist',
			listenedAt: new Date('2025-12-05T10:00:00Z')
		});
		const otherDel = insertRawScrobble(otherActorId, {
			trackName: 'Private Track',
			artistName: 'Private Artist',
			albumName: 'Secret Album',
			listenedAt: new Date('2025-12-05T10:00:30Z')
		});

		const crossRes = mergeAndCleanDuplicates(actorId, {
			clusters: [{ keep_id: otherKeep, delete_ids: [otherDel] }]
		});
		expect(crossRes).toEqual({ status: 'ok', deleted: 0, merged: 0, mergedFields: 0 });
		expect(db.select().from(scrobbles).where(eq(scrobbles.id, otherDel)).get()).toBeTruthy();
	});

	it('requires authentication on GET /api/scrobbles/duplicates and POST /api/scrobbles/duplicates/merge-clean', async () => {
		const unauthGet = await getDuplicatesApi({
			locals: { user: null },
			url: new URL('http://localhost/api/scrobbles/duplicates')
		} as Parameters<typeof getDuplicatesApi>[0]);
		expect(unauthGet.status).toBe(401);

		const unauthPost = await postMergeCleanApi({
			locals: { user: null },
			request: new Request('http://localhost/api/scrobbles/duplicates/merge-clean', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ clusters: [] })
			})
		} as Parameters<typeof postMergeCleanApi>[0]);
		expect(unauthPost.status).toBe(401);

		const authGet = await getDuplicatesApi({
			locals: { user: { actor: { id: actorId } } },
			url: new URL('http://localhost/api/scrobbles/duplicates?windowSeconds=300')
		} as Parameters<typeof getDuplicatesApi>[0]);
		expect(authGet.status).toBe(200);
		const body = (await authGet.json()) as { windowSeconds: number; clusters: unknown[] };
		expect(body.windowSeconds).toBe(300);
		expect(Array.isArray(body.clusters)).toBe(true);
	});

	it('scores metadata fields and federation URIs deterministically', () => {
		const empty = computeMetadataScore({
			albumName: '',
			albumArtist: null,
			recordingMbid: null,
			trackMbId: null,
			artistMbidsJson: null,
			isrc: null,
			originUrl: null,
			durationMs: null,
			releaseId: null,
			apActivityUri: null,
			atprotoUri: null,
			atprotoAlphaUri: null
		});
		expect(empty.score).toBe(0);

		const rich = computeMetadataScore({
			albumName: 'Kid A',
			albumArtist: 'Radiohead',
			recordingMbid: 'mbid',
			trackMbId: 'tmbid',
			artistMbidsJson: JSON.stringify([{ name: 'Radiohead', mbid: 'a' }]),
			isrc: 'GBAYE0000123',
			originUrl: 'https://example.com',
			durationMs: 240_000,
			releaseId: 'rel-1',
			apActivityUri: 'https://example.com/ap/1',
			atprotoUri: 'at://did/play/1',
			atprotoAlphaUri: null
		});
		expect(rich.score).toBe(11);
		expect(rich.artistMbidsCount).toBe(1);
	});

	it('respects short-track durations, blocks transitive chaining past windowMs, and requires matching track on ISRC', () => {
		const [guardActor] = db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/dupguard',
				handle: '@dupguard@fediscrobble.app',
				displayName: 'Guard User',
				isLocal: true
			})
			.returning({ id: actors.id })
			.all();

		const base = new Date('2025-12-01T12:00:00Z').getTime();
		// Legitimate back-to-back repeats of a 30s track (32s apart >= 30s * 0.85 = 25.5s)
		insertRawScrobble(guardActor.id, {
			trackName: 'Short Interlude',
			artistName: 'Guard Band',
			durationMs: 30_000,
			listenedAt: new Date(base)
		});
		insertRawScrobble(guardActor.id, {
			trackName: 'Short Interlude',
			artistName: 'Guard Band',
			durationMs: 30_000,
			listenedAt: new Date(base + 32_000)
		});

		// Transitive chain test (window 120s): 0s, 90s, 180s -> only 0s & 90s cluster (180s - 0s > 120s)
		const c1 = insertRawScrobble(guardActor.id, {
			trackName: 'Chain Song',
			artistName: 'Chain Band',
			listenedAt: new Date(base + 600_000)
		});
		const c2 = insertRawScrobble(guardActor.id, {
			trackName: 'Chain Song',
			artistName: 'Chain Band',
			listenedAt: new Date(base + 690_000)
		});
		const c3 = insertRawScrobble(guardActor.id, {
			trackName: 'Chain Song',
			artistName: 'Chain Band',
			listenedAt: new Date(base + 780_000)
		});

		// Mismatched titles sharing the same bad ISRC must not merge
		insertRawScrobble(guardActor.id, {
			trackName: 'Track Alpha',
			artistName: 'ISRC Band',
			isrc: 'USZZZ9900001',
			listenedAt: new Date(base + 1_200_000)
		});
		insertRawScrobble(guardActor.id, {
			trackName: 'Completely Different Beta',
			artistName: 'ISRC Band',
			isrc: 'USZZZ9900001',
			listenedAt: new Date(base + 1_210_000)
		});

		const scan = scanDuplicateScrobbles(guardActor.id, { windowSeconds: 120 });
		expect(scan.clusters).toHaveLength(1);
		const ids = scan.clusters[0].plays.map((p) => p.id).sort();
		expect(ids).toEqual([c1, c2].sort());
		expect(ids).not.toContain(c3);
	});
});
