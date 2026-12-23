import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { importLastFmEntries, parseLastFmCsv } from './portability';
import { DEFAULT_BATCH_CHUNK_SIZE } from './scrobble';
import { POST as importLastFm } from '../../routes/api/import/lastfm/+server';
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
});
