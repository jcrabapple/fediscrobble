import { beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, scrobbles } from './db/schema';
import { importLastFmEntries, parseLastFmCsv } from './portability';
import { DEFAULT_BATCH_CHUNK_SIZE } from './scrobble';
import { parseImportArchive } from '#lib/import-parsers';
import { POST as importLastFm } from '../../routes/api/import/lastfm/+server';
import { POST as importBatch } from '../../routes/api/import/batch/+server';
import { GET as exportArchive } from '../../routes/api/export/+server';

let portActor: typeof actors.$inferSelect;
let portAccount: typeof localAccounts.$inferSelect;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/portuser',
			handle: '@portuser@fediscrobble.app',
			displayName: 'Portability User',
			isLocal: true
		})
		.returning();
	portActor = actor;

	const [account] = await db
		.insert(localAccounts)
		.values({
			actorId: actor.id,
			username: 'portuser',
			instanceDomain: 'dmv.community',
			mastodonActorUri: 'https://dmv.community/@portuser',
			accessToken: 'tok_port'
		})
		.returning();
	portAccount = account;
});

describe('Last.fm CSV importer and ListenBrainz / ActivityStreams export', () => {
	it('parses both headerless 4-column and extended headered Last.fm CSVs', () => {
		const simpleCsv = [
			'"Tyler, The Creator","IGOR","EARFQUAKE","01 Dec 2026 15:20"',
			'Radiohead,In Rainbows,"Weird Fishes/Arpeggi",01 Dec 2026 15:26'
		].join('\n');

		const parsedSimple = parseLastFmCsv(simpleCsv);
		expect(parsedSimple).toHaveLength(2);
		expect(parsedSimple[0]).toMatchObject({
			artistName: 'Tyler, The Creator',
			albumName: 'IGOR',
			trackName: 'EARFQUAKE'
		});

		const extendedCsv = [
			'uts,utc_time,artist,artist_mbid,album,album_mbid,track,track_mbid',
			'1796141400,01 Dec 2026 16:10,Phoebe Bridgers,,Punisher,aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee,Kyoto,11111111-2222-3333-4444-555555555555'
		].join('\n');

		const parsedExt = parseLastFmCsv(extendedCsv);
		expect(parsedExt).toHaveLength(1);
		expect(parsedExt[0]).toMatchObject({
			artistName: 'Phoebe Bridgers',
			albumName: 'Punisher',
			trackName: 'Kyoto',
			releaseMbid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
			recordingMbid: '11111111-2222-3333-4444-555555555555'
		});
	});

	it('imports Last.fm CSV via endpoint, deduplicates re-imports, and exports both formats', async () => {
		const csv = [
			'artist,album,track,date',
			'"Jimmy Eat World","Bleed American","The Middle","02 Dec 2026 12:00"',
			'"Jimmy Eat World","Bleed American","Sweetness","02 Dec 2026 12:05"'
		].join('\n');

		const makeReq = () =>
			new Request('https://fediscrobble.app/api/import/lastfm', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ mode: 'csv', csv })
			});

		const firstRes = await importLastFm({
			locals: { user: { actor: portActor, account: portAccount } },
			request: makeReq()
		} as Parameters<typeof importLastFm>[0]);
		expect(firstRes.status).toBe(200);
		expect(await firstRes.json()).toEqual({
			status: 'ok',
			mode: 'csv',
			parsed: 2,
			imported: 2,
			duplicates: 0
		});

		const secondRes = await importLastFm({
			locals: { user: { actor: portActor, account: portAccount } },
			request: makeReq()
		} as Parameters<typeof importLastFm>[0]);
		expect(await secondRes.json()).toEqual({
			status: 'ok',
			mode: 'csv',
			parsed: 2,
			imported: 0,
			duplicates: 2
		});

		// Export ListenBrainz JSON
		const lbRes = await exportArchive({
			locals: { user: { actor: portActor, account: portAccount } },
			url: new URL('https://fediscrobble.app/api/export?format=listenbrainz')
		} as Parameters<typeof exportArchive>[0]);
		expect(lbRes.status).toBe(200);
		expect(lbRes.headers.get('content-disposition')).toContain('listenbrainz');
		const lbBody = (await lbRes.json()) as {
			format: string;
			count: number;
			listens: Array<{ track_metadata: { track_name: string } }>;
		};
		expect(lbBody.format).toBe('listenbrainz');
		expect(lbBody.count).toBe(2);
		expect(lbBody.listens.map((l) => l.track_metadata.track_name)).toContain('The Middle');

		// Export ActivityStreams JSON-LD
		const asRes = await exportArchive({
			locals: { user: { actor: portActor, account: portAccount } },
			url: new URL('https://fediscrobble.app/api/export?format=activitystreams')
		} as Parameters<typeof exportArchive>[0]);
		expect(asRes.status).toBe(200);
		expect(asRes.headers.get('content-type')).toContain('application/activity+json');
		const asBody = (await asRes.json()) as {
			'@context': string[];
			type: string;
			totalItems: number;
			orderedItems: Array<{ type: string; object: { type: string; name: string } }>;
		};
		expect(asBody['@context']).toContain('https://www.w3.org/ns/activitystreams');
		expect(asBody.type).toBe('OrderedCollection');
		expect(asBody.totalItems).toBe(2);
		expect(asBody.orderedItems[0]?.type).toBe('Listen');
		expect(asBody.orderedItems[0]?.object.type).toBe('Audio');
	});

	it('imports 500 Last.fm entries using chunked transactions instead of one transaction per row', async () => {
		const txSpy = vi.spyOn(db, 'transaction');
		try {
			const baseMs = new Date('2026-07-01T00:00:00Z').getTime();
			const entries = Array.from({ length: 500 }, (_, i) => ({
				artistName: `Port Artist ${i % 25}`,
				albumName: `Port Album ${i % 50}`,
				trackName: `Port Track ${i}`,
				listenedAt: new Date(baseMs + i * 240_000),
				releaseMbid: null,
				recordingMbid: null
			}));

			const res = await importLastFmEntries(portActor.id, entries, 'public');
			expect(res).toEqual({
				parsed: 500,
				imported: 500,
				duplicates: 0
			});
			expect(txSpy).toHaveBeenCalledTimes(Math.ceil(entries.length / DEFAULT_BATCH_CHUNK_SIZE));
		} finally {
			txSpy.mockRestore();
		}
	});

	it('round-trips FediScrobble ListenBrainz JSON export through /api/import/batch with zero errors and accurate duplicates', async () => {
		const lbRes = await exportArchive({
			locals: { user: { actor: portActor, account: portAccount } },
			url: new URL('https://fediscrobble.app/api/export?format=listenbrainz')
		} as Parameters<typeof exportArchive>[0]);
		expect(lbRes.status).toBe(200);
		const exportedJson = await lbRes.text();

		const parsed = parseImportArchive(exportedJson, 'auto', 'fediscrobble-listenbrainz.json');
		expect(parsed.format).toBe('listenbrainz');
		expect(parsed.skipped).toBe(0);
		expect(parsed.issues).toHaveLength(0);
		expect(parsed.listens.length).toBeGreaterThanOrEqual(2);

		const reimportRes = await importBatch({
			locals: { user: { actor: portActor, account: portAccount } },
			request: new Request('https://fediscrobble.app/api/import/batch', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					source: 'listenbrainz',
					visibility: 'public',
					listens: parsed.listens.slice(0, 500)
				})
			})
		} as Parameters<typeof importBatch>[0]);

		expect(reimportRes.status).toBe(200);
		const body = (await reimportRes.json()) as {
			status: string;
			received: number;
			imported: number;
			duplicates: number;
			invalid: number;
		};
		expect(body).toEqual({
			status: 'ok',
			received: Math.min(500, parsed.listens.length),
			imported: 0,
			duplicates: Math.min(500, parsed.listens.length),
			invalid: 0,
			errors: []
		});
	});

	it('commits /api/import/batch in one SQLite transaction, deduplicates, counts malformed rows, preserves visibility, and enforces 1000-play / 1 MB limits', async () => {
		const baseMs = new Date('2025-05-01T00:00:00Z').getTime();
		const listens: unknown[] = [
			{
				artistName: 'Batch Artist',
				trackName: 'Batch Song',
				albumName: 'Batch Album',
				listenedAt: new Date(baseMs).toISOString(),
				durationMs: 200_000
			},
			// Duplicate within +/-120s window
			{
				artistName: 'Batch Artist',
				trackName: 'Batch Song (Remastered)',
				albumName: 'Batch Album',
				listenedAt: new Date(baseMs + 60_000).toISOString()
			},
			// Invalid row (missing trackName)
			{
				artistName: 'Batch Artist',
				trackName: '',
				listenedAt: new Date(baseMs + 300_000).toISOString()
			},
			// Invalid row (bad timestamp)
			{
				artistName: 'Batch Artist',
				trackName: 'Valid Track',
				listenedAt: 'not-a-timestamp'
			}
		];

		const txSpy = vi.spyOn(db, 'transaction');
		try {
			const res = await importBatch({
				locals: { user: { actor: portActor, account: portAccount } },
				request: new Request('https://fediscrobble.app/api/import/batch', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						source: 'spotify',
						visibility: 'followers',
						listens
					})
				})
			} as Parameters<typeof importBatch>[0]);

			expect(res.status).toBe(200);
			const body = (await res.json()) as {
				status: string;
				received: number;
				imported: number;
				duplicates: number;
				invalid: number;
				errors: string[];
			};
			expect(body.status).toBe('ok');
			expect(body.received).toBe(4);
			expect(body.imported).toBe(1);
			expect(body.duplicates).toBe(1);
			expect(body.invalid).toBe(2);
			expect(body.errors).toHaveLength(2);
			expect(txSpy).toHaveBeenCalledTimes(1);
		} finally {
			txSpy.mockRestore();
		}

		// Verify user-selected visibility was preserved
		const [saved] = await db
			.select({ visibility: scrobbles.visibility, source: scrobbles.source })
			.from(scrobbles)
			.where(eq(scrobbles.trackName, 'Batch Song'))
			.limit(1);
		expect(saved).toEqual({ visibility: 'followers', source: 'import:spotify' });

		// Enforce >1,000 plays limit with HTTP 413
		const tooMany = Array.from({ length: 1001 }, (_, i) => ({
			artistName: 'A',
			trackName: `T${i}`,
			listenedAt: new Date(baseMs + i * 1000).toISOString()
		}));
		await expect(
			importBatch({
				locals: { user: { actor: portActor, account: portAccount } },
				request: new Request('https://fediscrobble.app/api/import/batch', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ listens: tooMany })
				})
			} as Parameters<typeof importBatch>[0])
		).rejects.toMatchObject({ status: 413 });

		// Enforce >1 MB payload limit with HTTP 413
		const hugePayload = JSON.stringify({
			listens: [
				{
					artistName: 'A'.repeat(1_100_000),
					trackName: 'Huge',
					listenedAt: new Date(baseMs).toISOString()
				}
			]
		});
		await expect(
			importBatch({
				locals: { user: { actor: portActor, account: portAccount } },
				request: new Request('https://fediscrobble.app/api/import/batch', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: hugePayload
				})
			} as Parameters<typeof importBatch>[0])
		).rejects.toMatchObject({ status: 413 });
	});

	it('paginates Last.fm API imports past page 5 with totalPages/hasMore metadata and returns 429 on rate limits', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const url = new URL(urlStr);
			const page = Number(url.searchParams.get('page') || '1');

			if (page === 7) {
				return Promise.resolve(
					new Response(JSON.stringify({ error: 29, message: 'Rate limit exceeded' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}

			const baseTs = Math.floor(new Date('2025-01-01T00:00:00Z').getTime() / 1000) + page * 10_000;
			return Promise.resolve(
				new Response(
					JSON.stringify({
						recenttracks: {
							'@attr': { page: String(page), totalPages: '6', total: '1200' },
							track: [
								{
									name: `Page ${page} Track`,
									artist: { '#text': 'LastFm Artist' },
									album: { '#text': 'LastFm Album' },
									date: { uts: String(baseTs) }
								}
							]
						}
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);
		});

		try {
			// Fetch page 6 (beyond the old 5-page / 1,000-play cap)
			const page6Res = await importLastFm({
				locals: { user: { actor: portActor, account: portAccount } },
				request: new Request('https://fediscrobble.app/api/import/lastfm', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						mode: 'api',
						username: 'some_lfm_user',
						apiKey: 'dummy_key',
						page: 6,
						visibility: 'unlisted'
					})
				})
			} as Parameters<typeof importLastFm>[0]);

			expect(page6Res.status).toBe(200);
			expect(await page6Res.json()).toEqual({
				status: 'ok',
				mode: 'api',
				page: 6,
				totalPages: 6,
				totalTracks: 1200,
				hasMore: false,
				parsed: 1,
				imported: 1,
				duplicates: 0,
				invalid: 0
			});

			// Fetch page 1 to verify hasMore=true
			const page1Res = await importLastFm({
				locals: { user: { actor: portActor, account: portAccount } },
				request: new Request('https://fediscrobble.app/api/import/lastfm', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						mode: 'api',
						username: 'some_lfm_user',
						apiKey: 'dummy_key',
						page: 1
					})
				})
			} as Parameters<typeof importLastFm>[0]);

			expect(page1Res.status).toBe(200);
			expect(await page1Res.json()).toMatchObject({
				page: 1,
				totalPages: 6,
				totalTracks: 1200,
				hasMore: true,
				imported: 1
			});

			// Rate-limit response returns 429 with Retry-After
			const rateRes = await importLastFm({
				locals: { user: { actor: portActor, account: portAccount } },
				request: new Request('https://fediscrobble.app/api/import/lastfm', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						mode: 'api',
						username: 'some_lfm_user',
						apiKey: 'dummy_key',
						page: 7
					})
				})
			} as Parameters<typeof importLastFm>[0]);

			expect(rateRes.status).toBe(429);
			expect(rateRes.headers.get('retry-after')).toBe('5');
		} finally {
			fetchSpy.mockRestore();
		}
	});
});
