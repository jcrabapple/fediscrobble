import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from './db';
import { actors, apiTokens, localAccounts } from './db/schema';
import { hashScrobbleToken } from './auth';
import {
	MusicBrainzError,
	clearMusicBrainzCacheForTest,
	lookupMusicBrainz,
	normalizeIsrc,
	normalizeMbid,
	parseMusicBrainzUrl,
	searchMusicBrainz
} from './musicbrainz';
import { setMusicBrainzRateLimitMsForTest } from './metadata';
import { GET as mbSearchApi } from '../../routes/api/v1/musicbrainz/search/+server';
import { GET as mbLookupApi } from '../../routes/api/v1/musicbrainz/lookup/+server';

const REC_MBID = '11111111-2222-3333-4444-555555555555';
const REL_MBID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const ARTIST_MBID = '99999999-8888-7777-6666-555555555555';
const token = 'tok_mb_actor_123456';

beforeAll(async () => {
	setMusicBrainzRateLimitMsForTest(0);
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/mbactor',
			handle: '@mbactor@fediscrobble.app',
			displayName: 'MB Actor',
			isLocal: true
		})
		.returning();
	await db.insert(localAccounts).values({
		actorId: actor.id,
		username: 'mbactor',
		instanceDomain: 'mastodon.social',
		mastodonActorUri: 'https://mastodon.social/@mbactor',
		accessToken: 'tok-mb-actor'
	});
	await db.insert(apiTokens).values({
		actorId: actor.id,
		tokenHash: hashScrobbleToken(token),
		name: 'MB Test'
	});
});

describe('MusicBrainz proxy parsing, SSRF guards and caching', () => {
	it('parses musicbrainz.org URLs and validates ISRC/MBID formats', () => {
		expect(parseMusicBrainzUrl(`https://musicbrainz.org/recording/${REC_MBID}`)).toEqual({
			type: 'recording',
			mbid: REC_MBID
		});
		expect(parseMusicBrainzUrl(`https://www.musicbrainz.org/release/${REL_MBID}?foo=1`)).toEqual({
			type: 'release',
			mbid: REL_MBID
		});
		expect(parseMusicBrainzUrl('https://evil.example/recording/' + REC_MBID)).toBeNull();
		expect(parseMusicBrainzUrl('http://musicbrainz.org/recording/' + REC_MBID)).toBeNull();
		expect(parseMusicBrainzUrl('https://musicbrainz.org/recording/not-a-uuid')).toBeNull();

		expect(normalizeIsrc('gb-bpw-98-00012')).toBe('GBBPW9800012');
		expect(normalizeIsrc('not-an-isrc')).toBeNull();
		expect(normalizeMbid(REC_MBID.toUpperCase())).toBe(REC_MBID);
		expect(normalizeMbid('nope')).toBeNull();
	});

	it('searches recordings, caches results and maps MusicBrainz errors', async () => {
		clearMusicBrainzCacheForTest();
		let fetchCount = 0;
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			fetchCount += 1;
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			expect(url).toContain('https://musicbrainz.org/ws/2/recording/');
			return Promise.resolve(
				new Response(
					JSON.stringify({
						recordings: [
							{
								id: REC_MBID,
								title: 'Jóga',
								score: 100,
								length: 305000,
								isrcs: ['GBBPW9800012'],
								'artist-credit': [{ name: 'Björk', artist: { id: ARTIST_MBID, name: 'Björk' } }],
								releases: [
									{
										id: REL_MBID,
										title: 'Homogenic',
										date: '1997-09-22',
										'release-group': { id: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff' }
									}
								]
							}
						]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			);
		});

		try {
			const res = await searchMusicBrainz({ type: 'recording', query: 'Jóga', artist: 'Björk' });
			expect(res.items).toHaveLength(1);
			expect(res.items[0]).toMatchObject({
				mbid: REC_MBID,
				title: 'Jóga',
				artist: 'Björk',
				release_name: 'Homogenic',
				release_mbid: REL_MBID,
				release_year: 1997,
				duration_ms: 305000,
				isrc: 'GBBPW9800012'
			});
			expect(res.items[0]?.artists[0]).toEqual({ name: 'Björk', mbid: ARTIST_MBID });
			expect(fetchCount).toBe(1);

			// Second identical call is served from the 5-minute LRU cache
			await searchMusicBrainz({ type: 'recording', query: 'Jóga', artist: 'Björk' });
			expect(fetchCount).toBe(1);
		} finally {
			fetchMock.mockRestore();
		}

		// Upstream 404 maps to a typed MusicBrainzError
		const notFoundMock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response('Not found', { status: 404 }));
		try {
			await expect(lookupMusicBrainz({ mbid: REC_MBID, type: 'recording' })).rejects.toMatchObject({
				status: 404
			});
		} finally {
			notFoundMock.mockRestore();
		}

		// Blank query / invalid URL rejected before any fetch
		await expect(searchMusicBrainz({ type: 'recording', query: '   ' })).rejects.toBeInstanceOf(
			MusicBrainzError
		);
		await expect(
			lookupMusicBrainz({ url: 'https://evil.example/recording/' + REC_MBID })
		).rejects.toMatchObject({ status: 400 });
	});

	it('looks up ISRCs and pasted MusicBrainz URLs, returning release pick lists', async () => {
		clearMusicBrainzCacheForTest();
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/ws/2/isrc/GBBPW9800012')) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							recordings: [
								{
									id: REC_MBID,
									title: 'Jóga',
									length: 305000,
									'artist-credit': [{ name: 'Björk', artist: { id: ARTIST_MBID } }],
									releases: [
										{ id: REL_MBID, title: 'Homogenic', date: '1997-09-22', country: 'GB' },
										{ id: 'cccccccc-dddd-eeee-ffff-000000000000', title: 'Homogenic (Deluxe)' }
									]
								}
							]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			if (url.includes(`/ws/2/recording/${REC_MBID}`)) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							id: REC_MBID,
							title: 'Jóga',
							length: 305000,
							isrcs: ['GBBPW9800012'],
							'artist-credit': [{ name: 'Björk', artist: { id: ARTIST_MBID } }],
							releases: [{ id: REL_MBID, title: 'Homogenic' }]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
				);
			}
			return Promise.resolve(new Response('Not found', { status: 404 }));
		});

		try {
			const isrc = await lookupMusicBrainz({ isrc: 'GBBPW9800012' });
			expect(isrc.type).toBe('recording');
			expect(isrc.mbid).toBe(REC_MBID);
			expect(isrc.releases?.length).toBe(2);
			expect(isrc.releases?.[0]?.mbid).toBe(REL_MBID);

			const byUrl = await lookupMusicBrainz({
				url: `https://musicbrainz.org/recording/${REC_MBID}`
			});
			expect(byUrl.title).toBe('Jóga');
			expect(byUrl.isrc).toBe('GBBPW9800012');
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('requires authentication on search/lookup APIs and serves authenticated results privately', async () => {
		const unauth = await mbSearchApi({
			request: new Request(
				'https://fediscrobble.app/api/v1/musicbrainz/search?type=recording&q=test'
			),
			url: new URL('https://fediscrobble.app/api/v1/musicbrainz/search?type=recording&q=test'),
			locals: { user: null }
		} as Parameters<typeof mbSearchApi>[0]);
		expect(unauth.status).toBe(401);

		clearMusicBrainzCacheForTest();
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
			Promise.resolve(
				new Response(
					JSON.stringify({ artists: [{ id: ARTIST_MBID, name: 'Björk', score: 100 }] }),
					{
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					}
				)
			)
		);
		try {
			const authed = await mbSearchApi({
				request: new Request(
					'https://fediscrobble.app/api/v1/musicbrainz/search?type=artist&q=Bjork',
					{ headers: { Authorization: `Token ${token}` } }
				),
				url: new URL('https://fediscrobble.app/api/v1/musicbrainz/search?type=artist&q=Bjork'),
				locals: { user: null }
			} as Parameters<typeof mbSearchApi>[0]);
			expect(authed.status).toBe(200);
			expect(authed.headers.get('cache-control')).toBe('private, no-store');
			const body = (await authed.json()) as { items: Array<{ title: string }> };
			expect(body.items[0]?.title).toBe('Björk');
		} finally {
			fetchMock.mockRestore();
		}

		const lookupBad = await mbLookupApi({
			request: new Request('https://fediscrobble.app/api/v1/musicbrainz/lookup', {
				headers: { Authorization: `Token ${token}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/musicbrainz/lookup'),
			locals: { user: null }
		} as Parameters<typeof mbLookupApi>[0]);
		expect(lookupBad.status).toBe(400);
	});
});
