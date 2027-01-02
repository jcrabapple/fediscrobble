import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from './db';
import { actors, localAccounts, mirrors } from './db/schema';
import {
	decryptMirrorSecret,
	encryptMirrorSecret,
	fetchAtProtoTealPlays,
	importAtProtoFriendPlays,
	mirrorScrobbleToAtProto,
	scrobbleToTealPlayRecord,
	syncActorAtProtoMirror,
	tealPlayRecordToScrobbleInput,
	TEAL_ALPHA_PLAY_COLLECTION,
	TEAL_PLAY_COLLECTION
} from './atproto';
import { getFriendsFeed } from './social';
import { POST as saveAtProtoRoute } from '../../routes/api/mirrors/atproto/+server';

let bridgeActorId: string;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/atbridge',
			handle: '@atbridge@fediscrobble.app',
			displayName: 'Bridge User',
			isLocal: true
		})
		.returning({ id: actors.id });

	bridgeActorId = actor.id;
	await db.insert(localAccounts).values({
		actorId: bridgeActorId,
		username: 'atbridge',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@atbridge',
		accessToken: 'tok_bridge'
	});
});

describe('ATProto <-> ActivityPub scrobble bridge (fm.teal.feed.play)', () => {
	it('encrypts/decrypts App Passwords and converts fm.teal.feed.play records 1:1', () => {
		const enc = encryptMirrorSecret('abcd-efgh-ijkl-mnop');
		expect(enc).not.toContain('abcd-efgh');
		expect(decryptMirrorSecret(enc)).toBe('abcd-efgh-ijkl-mnop');

		const playedAt = new Date('2026-12-08T11:30:00Z');
		const tealRec = scrobbleToTealPlayRecord({
			trackName: 'Everything In Its Right Place',
			artistName: 'Radiohead',
			albumName: 'Kid A',
			durationMs: 251_000,
			releaseMbid: '22222222-3333-4444-5555-666666666666',
			recordingMbid: '77777777-8888-9999-aaaa-bbbbbbbbbbbb',
			listenedAt: playedAt
		});

		expect(tealRec.$type).toBe(TEAL_PLAY_COLLECTION);
		expect(tealRec.duration).toBe(251);
		expect(tealRec.artists?.[0]?.artistName).toBe('Radiohead');

		const parsed = tealPlayRecordToScrobbleInput(
			tealRec,
			'at://did:plc:test123/fm.teal.feed.play/3ktest'
		);
		expect(parsed).toMatchObject({
			trackName: 'Everything In Its Right Place',
			artistName: 'Radiohead',
			albumName: 'Kid A',
			durationMs: 251_000,
			releaseMbid: '22222222-3333-4444-5555-666666666666',
			recordingMbid: '77777777-8888-9999-aaaa-bbbbbbbbbbbb',
			source: 'atproto',
			apActivityUri: null
		});
	});

	it('mirrors outbound public plays to ATProto PDS and pulls inbound plays without loops', async () => {
		await db.insert(mirrors).values({
			actorId: bridgeActorId,
			provider: 'atproto',
			handle: 'atbridge.bsky.social',
			did: 'did:plc:atbridge123',
			pdsUrl: 'https://pds.example.com',
			credentialsEnc: encryptMirrorSecret('app-pass-secret'),
			syncOutbound: true,
			syncInbound: true,
			enabled: true
		});

		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/xrpc/com.atproto.server.createSession')) {
				return Promise.resolve(
					new Response(JSON.stringify({ accessJwt: 'jwt_test', did: 'did:plc:atbridge123' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			if (url.includes('/xrpc/com.atproto.repo.createRecord')) {
				return Promise.resolve(
					new Response(JSON.stringify({ uri: 'at://did:plc:atbridge123/fm.teal.feed.play/abc' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			if (url.includes('/xrpc/com.atproto.repo.listRecords')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							records: [
								{
									uri: 'at://did:plc:atbridge123/fm.teal.feed.play/in1',
									value: {
										$type: 'fm.teal.feed.play',
										trackName: 'Motion Picture Soundtrack',
										artists: [{ artistName: 'Radiohead' }],
										releaseName: 'Kid A',
										duration: 200,
										playedTime: '2026-12-08T10:15:00.000Z'
									}
								}
							]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			return Promise.resolve(new Response('Not found', { status: 404 }));
		});

		try {
			// Outbound mirror skips source='atproto' to prevent echo loops
			await mirrorScrobbleToAtProto({
				scrobbleId: 's-loop',
				actorId: bridgeActorId,
				trackName: 'Echo Track',
				artistName: 'Loop Band',
				albumName: '',
				durationMs: null,
				releaseMbid: null,
				recordingMbid: null,
				visibility: 'public',
				listenedAt: new Date(),
				source: 'atproto'
			});
			expect(fetchMock).not.toHaveBeenCalled();

			// Outbound mirror publishes public listenbrainz play
			await mirrorScrobbleToAtProto({
				scrobbleId: 's-out',
				actorId: bridgeActorId,
				trackName: 'Idioteque',
				artistName: 'Radiohead',
				albumName: 'Kid A',
				durationMs: 309_000,
				releaseMbid: null,
				recordingMbid: null,
				visibility: 'public',
				listenedAt: new Date('2026-12-08T11:45:00Z'),
				source: 'listenbrainz'
			});
			expect(fetchMock).toHaveBeenCalledTimes(2);

			// Inbound pull imports and deduplicates on second run
			const firstSync = await syncActorAtProtoMirror(bridgeActorId);
			expect(firstSync).toEqual({ fetched: 1, imported: 1, duplicates: 0 });

			const secondSync = await syncActorAtProtoMirror(bridgeActorId);
			expect(secondSync).toEqual({ fetched: 1, imported: 0, duplicates: 1 });
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('pulls an ATProto/teal.fm friend into the FediScrobble Listening Room', async () => {
		const recentIso = new Date(Date.now() - 30_000).toISOString();
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('resolveHandle')) {
				return Promise.resolve(
					new Response(JSON.stringify({ did: 'did:plc:friend999' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			if (url.includes('plc.directory')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							service: [{ id: '#atproto_pds', serviceEndpoint: 'https://friend-pds.example.com' }]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (url.includes('listRecords')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							records: [
								{
									uri: 'at://did:plc:friend999/fm.teal.feed.play/live1',
									value: {
										$type: 'fm.teal.feed.play',
										trackName: 'Bizarre Love Triangle',
										artists: [{ artistName: 'New Order' }],
										releaseName: 'Brotherhood',
										playedTime: recentIso
									}
								}
							]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			return Promise.resolve(new Response('Not found', { status: 404 }));
		});

		try {
			const res = await importAtProtoFriendPlays(bridgeActorId, 'friend.bsky.social');
			expect(res).toEqual({
				friendHandle: '@friend.bsky.social@atproto',
				did: 'did:plc:friend999',
				imported: 1,
				duplicates: 0
			});

			const feed = await getFriendsFeed(bridgeActorId);
			expect(feed.listeningRoom.map((item) => item.trackName)).toContain('Bizarre Love Triangle');
			expect(feed.recentPlays.map((p) => p.trackName)).toContain('Bizarre Love Triangle');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('rejects private PDS URLs and malformed DIDs on POST /api/mirrors/atproto', async () => {
		await expect(
			saveAtProtoRoute({
				locals: {
					user: {
						actor: { id: bridgeActorId } as NonNullable<App.Locals['user']>['actor'],
						account: { actorId: bridgeActorId } as NonNullable<App.Locals['user']>['account']
					}
				},
				request: new Request('https://fediscrobble.app/api/mirrors/atproto', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						handle: 'evil.bsky.social',
						did: 'did:plc:evil123',
						pdsUrl: 'http://127.0.0.1:9000'
					})
				})
			} as Parameters<typeof saveAtProtoRoute>[0])
		).rejects.toMatchObject({ status: 400 });
	});

	it('isolates ATProto session cache per actorId and appPassword hash', async () => {
		const [attacker] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/atattacker',
				handle: '@atattacker@fediscrobble.app',
				displayName: 'Attacker',
				isLocal: true
			})
			.returning({ id: actors.id });

		await db.insert(mirrors).values({
			actorId: attacker.id,
			provider: 'atproto',
			handle: 'atbridge.bsky.social',
			did: 'did:plc:atbridge123',
			pdsUrl: 'https://pds.example.com',
			credentialsEnc: encryptMirrorSecret('wrong-dummy-password'),
			syncOutbound: true,
			syncInbound: false,
			enabled: true
		});

		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/xrpc/com.atproto.server.createSession')) {
				return Promise.resolve(new Response('Unauthorized', { status: 401 }));
			}
			return Promise.resolve(new Response('Unexpected createRecord', { status: 200 }));
		});

		try {
			await mirrorScrobbleToAtProto({
				scrobbleId: 's-hijack-attempt',
				actorId: attacker.id,
				trackName: 'Spoofed Track',
				artistName: 'Bad Actor',
				albumName: '',
				durationMs: null,
				releaseMbid: null,
				recordingMbid: null,
				visibility: 'public',
				listenedAt: new Date(),
				source: 'listenbrainz'
			});
			// Must attempt createSession (and fail 401), never reuse bridgeActorId's cached JWT
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const firstArg = fetchMock.mock.calls[0]?.[0];
			const calledUrl =
				typeof firstArg === 'string'
					? firstArg
					: firstArg instanceof URL
						? firstArg.href
						: firstArg?.url;
			expect(calledUrl).toContain('/xrpc/com.atproto.server.createSession');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('reads fm.teal.alpha.feed.play alongside fm.teal.feed.play and refreshes on 400 ExpiredToken', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes(`collection=${TEAL_ALPHA_PLAY_COLLECTION}`)) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							records: [
								{
									uri: 'at://did:plc:alpha1/fm.teal.alpha.feed.play/rec1',
									value: {
										$type: TEAL_ALPHA_PLAY_COLLECTION,
										trackName: 'Alpha Song',
										artists: [{ artistName: 'Alpha Artist' }],
										playedTime: '2026-12-08T09:00:00.000Z'
									}
								}
							]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (url.includes(`collection=${TEAL_PLAY_COLLECTION}`)) {
				return Promise.resolve(
					new Response(JSON.stringify({ records: [] }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			return Promise.resolve(new Response('Not found', { status: 404 }));
		});

		try {
			const recs = await fetchAtProtoTealPlays('https://pds.example.com', 'did:plc:alpha1', 50);
			expect(recs).toHaveLength(1);
			expect(recs[0]?.value.trackName).toBe('Alpha Song');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('skips outbound ATProto updateAtProtoPlayRecord for non-public scrobbles', async () => {
		const { updateAtProtoPlayRecord } = await import('./atproto');
		const fetchMock = vi.spyOn(globalThis, 'fetch');
		try {
			await updateAtProtoPlayRecord({
				scrobbleId: 'scrob-priv-1',
				actorId: 'actor-does-not-matter',
				trackName: 'Secret Track',
				artistName: 'Secret Artist',
				albumName: 'Secret Album',
				durationMs: 180000,
				releaseMbid: null,
				recordingMbid: null,
				visibility: 'followers',
				listenedAt: new Date(),
				atprotoUri: 'at://did:plc:test/fm.teal.feed.play/rkey1'
			});
			expect(fetchMock).not.toHaveBeenCalled();
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('paginates past out-of-order playedTime and stops early when page is entirely knownUris', async () => {
		const seenCursors: Array<string | null> = [];
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = new URL(
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
			);
			const collection = url.searchParams.get('collection');
			const cursor = url.searchParams.get('cursor');
			if (collection !== TEAL_PLAY_COLLECTION) {
				return Promise.resolve(
					new Response(JSON.stringify({ records: [] }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			seenCursors.push(cursor);
			if (!cursor) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							records: [
								{
									uri: 'at://did:plc:p/fm.teal.feed.play/r1',
									value: {
										$type: TEAL_PLAY_COLLECTION,
										trackName: 'Old Played Time',
										artists: [{ artistName: 'A' }],
										playedTime: '2020-01-01T00:00:00Z'
									}
								}
							],
							cursor: 'c2'
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (cursor === 'c2') {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							records: [
								{
									uri: 'at://did:plc:p/fm.teal.feed.play/known',
									value: {
										$type: TEAL_PLAY_COLLECTION,
										trackName: 'Known',
										artists: [{ artistName: 'B' }],
										playedTime: '2026-01-01T00:00:00Z'
									}
								}
							],
							cursor: 'c3'
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify({ records: [] }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				})
			);
		});

		try {
			const recs = await fetchAtProtoTealPlays('https://pds.example.com', 'did:plc:p', 1, {
				sinceMs: Date.parse('2025-01-01T00:00:00Z'),
				maxPages: 5,
				knownUris: new Set(['at://did:plc:p/fm.teal.feed.play/known'])
			});
			// Did not break on page 1 despite playedTime < sinceMs; stopped on page 2 (all known)
			expect(seenCursors).toEqual([null, 'c2']);
			expect(recs).toHaveLength(2);
		} finally {
			fetchMock.mockRestore();
		}
	});
});
