import { beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from './db';
import { actors, apiTokens, localAccounts, mirrors, scrobbles } from './db/schema';
import { generateScrobbleToken, hashScrobbleToken } from './auth';
import { encryptMirrorSecret, updateAtProtoPlayRecord, deleteAtProtoPlayRecord } from './atproto';
import { recordScrobble } from './scrobble';
import { POST as submitListens } from '../../routes/1/submit-listens/+server';
import { GET as getListens } from '../../routes/1/user/[username]/listens/+server';
import { GET as getFollowers } from '../../routes/1/user/[username]/followers/+server';
import { GET as getDailyActivity } from '../../routes/1/stats/user/[username]/daily-activity/+server';
import { GET as getSitewide } from '../../routes/1/stats/sitewide/[metric]/+server';
import { GET as audioscrobblerGet, POST as audioscrobblerPost } from '../../routes/2.0/+server';
import { GET as getWellKnown } from '../../routes/.well-known/fediscrobble/+server';

let actorId: string;
let otherActorId: string;
let lbToken: string;
let lfmToken: string;

beforeAll(async () => {
	lbToken = generateScrobbleToken();
	lfmToken = generateScrobbleToken();
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/protoactor',
			handle: '@protoactor@fediscrobble.app',
			displayName: 'Proto Actor',
			isLocal: true
		})
		.returning();
	actorId = actor.id;
	await db.insert(localAccounts).values({
		actorId,
		username: 'protoactor',
		instanceDomain: 'mastodon.social',
		mastodonActorUri: 'https://mastodon.social/@protoactor',
		accessToken: 'tok-proto',
		scrobbleTokenHash: hashScrobbleToken(lbToken),
		prefsJson: '{}'
	});
	await db.insert(apiTokens).values({
		actorId,
		tokenHash: hashScrobbleToken(lfmToken),
		name: 'Proto LFM'
	});

	const [other] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/protofollower',
			handle: '@protofollower@fediscrobble.app',
			displayName: 'Proto Follower',
			isLocal: true
		})
		.returning();
	otherActorId = other.id;
	await db.insert(localAccounts).values({
		actorId: otherActorId,
		username: 'protofollower',
		instanceDomain: 'mastodon.social',
		mastodonActorUri: 'https://mastodon.social/@protofollower',
		accessToken: 'tok-proto-follower',
		prefsJson: '{}'
	});
});

describe('ListenBrainz /1/* Wave 2 extensions', () => {
	it('persists track_mbid, artist_mbids, isrc, origin_url and media_player on submit-listens', async () => {
		const body = JSON.stringify({
			listen_type: 'single',
			payload: [
				{
					listened_at: Math.floor(Date.now() / 1000) - 60,
					track_metadata: {
						artist_name: 'LB Artist',
						track_name: 'LB Track',
						release_name: 'LB Album',
						additional_info: {
							duration_ms: 200000,
							release_mbid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
							recording_mbid: '11111111-2222-3333-4444-555555555555',
							track_mbid: '11111111-2222-3333-4444-555555555555',
							artist_mbids: ['99999999-8888-7777-6666-555555555555'],
							isrc: 'GBBPW9800012',
							origin_url: 'https://example.com/track',
							media_player: 'Spotify',
							fediscrobble_visibility: 'public'
						}
					}
				}
			]
		});
		const res = await submitListens({
			request: new Request('https://fediscrobble.app/1/submit-listens', {
				method: 'POST',
				headers: {
					Authorization: `Token ${lbToken}`,
					'Content-Type': 'application/json'
				},
				body
			}),
			url: new URL('https://fediscrobble.app/1/submit-listens')
		} as Parameters<typeof submitListens>[0]);
		expect(res.status).toBe(200);
		const jsonBody = (await res.json()) as { status: string; accepted: number };
		expect(jsonBody.status).toBe('ok');
		expect(jsonBody.accepted).toBe(1);

		const [row] = await db
			.select()
			.from(scrobbles)
			.where(and(eq(scrobbles.actorId, actorId), eq(scrobbles.trackName, 'LB Track')));
		expect(row?.trackMbId).toBe('11111111-2222-3333-4444-555555555555');
		expect(row?.artistMbidsJson).toContain('99999999-8888-7777-6666-555555555555');
		expect(row?.isrc).toBe('GBBPW9800012');
		expect(row?.originUrl).toBe('https://example.com/track');
		expect(row?.mediaPlayer).toBe('Spotify');

		// Returned in /1/user/[username]/listens track_metadata
		const listensRes = await getListens({
			params: { username: 'protoactor' },
			request: new Request('https://fediscrobble.app/1/user/protoactor/listens?count=5'),
			url: new URL('https://fediscrobble.app/1/user/protoactor/listens?count=5')
		} as Parameters<typeof getListens>[0]);
		expect(listensRes.status).toBe(200);
		const listensBody = (await listensRes.json()) as {
			payload: {
				listens: Array<{
					track_metadata: { additional_info: Record<string, unknown> };
				}>;
			};
		};
		const first = listensBody.payload.listens.find(
			(l) => l.track_metadata.additional_info.isrc === 'GBBPW9800012'
		);
		expect(first).toBeDefined();
		expect(first?.track_metadata.additional_info.artist_mbids).toEqual([
			'99999999-8888-7777-6666-555555555555'
		]);
		expect(first?.track_metadata.additional_info.track_mbid).toBe(
			'11111111-2222-3333-4444-555555555555'
		);
		expect(first?.track_metadata.additional_info.origin_url).toBe('https://example.com/track');
		expect(first?.track_metadata.additional_info.media_player).toBe('Spotify');
	});

	it('serves followers, daily-activity and sitewide stats in ListenBrainz shape', async () => {
		const followersRes = await getFollowers({
			params: { username: 'protoactor' },
			request: new Request('https://fediscrobble.app/1/user/protoactor/followers'),
			url: new URL('https://fediscrobble.app/1/user/protoactor/followers')
		} as Parameters<typeof getFollowers>[0]);
		expect(followersRes.status).toBe(200);
		const followersBody = (await followersRes.json()) as { user: string; followers: string[] };
		expect(followersBody.user).toBe('protoactor');
		expect(Array.isArray(followersBody.followers)).toBe(true);

		const dailyRes = await getDailyActivity({
			params: { username: 'protoactor' },
			request: new Request(
				'https://fediscrobble.app/1/stats/user/protoactor/daily-activity?range=week'
			),
			url: new URL('https://fediscrobble.app/1/stats/user/protoactor/daily-activity?range=week')
		} as Parameters<typeof getDailyActivity>[0]);
		expect(dailyRes.status).toBe(200);
		const dailyBody = (await dailyRes.json()) as {
			payload: {
				daily_activity: Array<{ day: string; listen_count: number }>;
				day_of_week: Record<string, number>;
				hour_of_day: Record<string, number>;
			};
		};
		expect(Object.keys(dailyBody.payload.hour_of_day)).toHaveLength(24);
		expect(dailyBody.payload.day_of_week.Monday).toBeTypeOf('number');
		expect(dailyBody.payload.daily_activity.length).toBeGreaterThan(0);

		const sitewideRes = await getSitewide({
			params: { metric: 'artists' },
			url: new URL('https://fediscrobble.app/1/stats/sitewide/artists?range=all_time&count=500')
		} as Parameters<typeof getSitewide>[0]);
		expect(sitewideRes.status).toBe(200);
		const sitewideBody = (await sitewideRes.json()) as {
			payload: { artists: Array<{ artist_name: string; listen_count: number }> };
		};
		expect(sitewideBody.payload.artists.some((a) => a.artist_name === 'LB Artist')).toBe(true);

		const badMetric = await getSitewide({
			params: { metric: 'bogus' },
			url: new URL('https://fediscrobble.app/1/stats/sitewide/bogus')
		} as Parameters<typeof getSitewide>[0]);
		expect(badMetric.status).toBe(404);
	});
});

describe('ATProto updatePlay/deletePlay twin sync and error resilience', () => {
	it('sends putRecord to both stable and alpha twins and deleteRecord to both', async () => {
		await db.insert(mirrors).values({
			actorId,
			provider: 'atproto',
			handle: 'protoactor.bsky.social',
			did: 'did:plc:protoactor',
			pdsUrl: 'https://pds.example.com',
			credentialsEnc: encryptMirrorSecret('app-pass-proto'),
			syncOutbound: true,
			syncInbound: false,
			enabled: true
		});

		const calls: string[] = [];
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			calls.push(url);
			if (url.includes('/xrpc/com.atproto.server.createSession')) {
				return Promise.resolve(
					new Response(JSON.stringify({ accessJwt: 'jwt_proto', did: 'did:plc:protoactor' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify({ uri: 'at://did:plc:protoactor/fm.teal.feed.play/x' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				})
			);
		});

		try {
			await updateAtProtoPlayRecord({
				scrobbleId: 'sc-1',
				actorId,
				trackName: 'Edited Track',
				artistName: 'Edited Artist',
				albumName: 'Edited Album',
				durationMs: 180000,
				releaseMbid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
				recordingMbid: '11111111-2222-3333-4444-555555555555',
				trackMbId: '11111111-2222-3333-4444-555555555555',
				artistMbids: [{ name: 'Edited Artist', mbid: '99999999-8888-7777-6666-555555555555' }],
				isrc: 'GBBPW9800012',
				originUrl: 'https://example.com/track',
				mediaPlayer: 'Spotify',
				visibility: 'public',
				listenedAt: new Date('2026-05-01T12:00:00Z'),
				atprotoUri: 'at://did:plc:protoactor/fm.teal.feed.play/stable1',
				atprotoAlphaUri: 'at://did:plc:protoactor/fm.teal.alpha.feed.play/alpha1'
			});

			const putCalls = calls.filter((c) => c.includes('/xrpc/com.atproto.repo.putRecord'));
			expect(putCalls).toHaveLength(2);

			calls.length = 0;
			await deleteAtProtoPlayRecord(
				actorId,
				'at://did:plc:protoactor/fm.teal.feed.play/stable1',
				'at://did:plc:protoactor/fm.teal.alpha.feed.play/alpha1'
			);
			const deleteCalls = calls.filter((c) => c.includes('/xrpc/com.atproto.repo.deleteRecord'));
			expect(deleteCalls).toHaveLength(2);

			const [mirrorRow] = await db
				.select({ lastError: mirrors.lastError })
				.from(mirrors)
				.where(eq(mirrors.actorId, actorId));
			expect(mirrorRow?.lastError).toBeNull();
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('records PDS failures on mirrors.lastError without throwing or rolling back local edits', async () => {
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response('Internal error', { status: 500 }));

		try {
			await expect(
				updateAtProtoPlayRecord({
					scrobbleId: 'sc-err',
					actorId,
					trackName: 'Err Track',
					artistName: 'Err Artist',
					albumName: '',
					durationMs: null,
					releaseMbid: null,
					recordingMbid: null,
					visibility: 'public',
					listenedAt: new Date(),
					atprotoUri: 'at://did:plc:protoactor/fm.teal.feed.play/stable1'
				})
			).resolves.toBeUndefined();
			await expect(
				deleteAtProtoPlayRecord(actorId, 'at://did:plc:protoactor/fm.teal.feed.play/stable1')
			).resolves.toBeUndefined();

			const [mirrorRow] = await db
				.select({ lastError: mirrors.lastError })
				.from(mirrors)
				.where(eq(mirrors.actorId, actorId));
			expect(mirrorRow?.lastError).toBeTruthy();
		} finally {
			fetchMock.mockRestore();
		}

		// Local scrobble edit still succeeds even though the PDS is failing
		const created = await recordScrobble(actorId, {
			artistName: 'Err Artist',
			trackName: 'Err Track',
			albumName: 'Err Album',
			atprotoUri: 'at://did:plc:protoactor/fm.teal.feed.play/errlocal',
			skipFederation: true,
			skipStream: true,
			skipEditRules: true
		});
		expect(created.status).toBe('recorded');
	});
});

describe('Audioscrobbler /2.0/ Wave 2 methods', () => {
	it('allows read-only *.get* over GET but keeps write methods POST-only', async () => {
		const getTopArtists = await audioscrobblerGet({
			request: new Request(
				'https://fediscrobble.app/2.0/?method=user.getTopArtists&user=protoactor&period=overall&format=json'
			),
			url: new URL(
				'https://fediscrobble.app/2.0/?method=user.getTopArtists&user=protoactor&period=overall&format=json'
			)
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(getTopArtists.status).toBe(200);
		const topBody = (await getTopArtists.json()) as {
			topartists: { artist: Array<{ name: string }> };
		};
		expect(topBody.topartists.artist.some((a) => a.name === 'LB Artist')).toBe(true);

		const writeViaGet = await audioscrobblerGet({
			request: new Request(
				'https://fediscrobble.app/2.0/?method=track.scrobble&artist=X&track=Y&sk=none&format=json'
			),
			url: new URL(
				'https://fediscrobble.app/2.0/?method=track.scrobble&artist=X&track=Y&sk=none&format=json'
			)
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(writeViaGet.status).toBe(405);

		const authViaGet = await audioscrobblerGet({
			request: new Request(
				'https://fediscrobble.app/2.0/?method=auth.getMobileSession&username=protoactor&password=x&format=json'
			),
			url: new URL(
				'https://fediscrobble.app/2.0/?method=auth.getMobileSession&username=protoactor&password=x&format=json'
			)
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(authViaGet.status).toBe(405);
	});

	it('supports track.love/unlove, tags, recent tracks and friends', async () => {
		const post = async (fields: Record<string, string>) => {
			const body = new URLSearchParams(fields).toString();
			const req = new Request('https://fediscrobble.app/2.0/', {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body
			});
			return audioscrobblerPost({
				request: req,
				url: new URL(req.url)
			} as Parameters<typeof audioscrobblerPost>[0]);
		};

		const loveRes = await post({
			method: 'track.love',
			sk: lfmToken,
			artist: 'LB Artist',
			track: 'LB Track',
			format: 'json'
		});
		expect(loveRes.status).toBe(200);
		expect(((await loveRes.json()) as { status: string }).status).toBe('ok');

		const lovedRes = await audioscrobblerGet({
			request: new Request(
				'https://fediscrobble.app/2.0/?method=user.getLovedTracks&user=protoactor&format=json'
			),
			url: new URL(
				'https://fediscrobble.app/2.0/?method=user.getLovedTracks&user=protoactor&format=json'
			)
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(lovedRes.status).toBe(200);
		const lovedBody = (await lovedRes.json()) as {
			lovedtracks: { track: Array<{ name: string }> };
		};
		expect(lovedBody.lovedtracks.track.some((t) => t.name === 'LB Track')).toBe(true);

		const unloveRes = await post({
			method: 'track.unlove',
			sk: lfmToken,
			artist: 'LB Artist',
			track: 'LB Track',
			format: 'json'
		});
		expect(unloveRes.status).toBe(200);

		const addTagsRes = await post({
			method: 'artist.addTags',
			sk: lfmToken,
			artist: 'LFM Tag Artist',
			tags: 'electronic, ambient',
			format: 'json'
		});
		expect(addTagsRes.status).toBe(200);
		const addTagsBody = (await addTagsRes.json()) as { tags: Array<{ name: string }> };
		expect(addTagsBody.tags.map((t) => t.name)).toEqual(['ambient', 'electronic']);

		const getTagsRes = await audioscrobblerGet({
			request: new Request(
				'https://fediscrobble.app/2.0/?method=artist.getTags&artist=LFM%20Tag%20Artist&format=json'
			),
			url: new URL(
				'https://fediscrobble.app/2.0/?method=artist.getTags&artist=LFM%20Tag%20Artist&format=json'
			)
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(getTagsRes.status).toBe(200);
		const getTagsBody = (await getTagsRes.json()) as { tags: { tag: Array<{ name: string }> } };
		expect(getTagsBody.tags.tag.map((t) => t.name)).toEqual(['ambient', 'electronic']);

		const removeTagRes = await post({
			method: 'artist.removeTag',
			sk: lfmToken,
			artist: 'LFM Tag Artist',
			tag: 'ambient',
			format: 'json'
		});
		expect(removeTagRes.status).toBe(200);

		const recentRes = await audioscrobblerGet({
			request: new Request(
				'https://fediscrobble.app/2.0/?method=user.getRecentTracks&user=protoactor&limit=5&format=json'
			),
			url: new URL(
				'https://fediscrobble.app/2.0/?method=user.getRecentTracks&user=protoactor&limit=5&format=json'
			)
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(recentRes.status).toBe(200);
		const recentBody = (await recentRes.json()) as {
			recenttracks: { track: Array<{ name: string }>; '@attr': { user: string } };
		};
		expect(recentBody.recenttracks['@attr'].user).toBe('protoactor');
		expect(recentBody.recenttracks.track.length).toBeGreaterThan(0);

		const friendsRes = await audioscrobblerGet({
			request: new Request(
				'https://fediscrobble.app/2.0/?method=user.getFriends&user=protoactor&format=json'
			),
			url: new URL(
				'https://fediscrobble.app/2.0/?method=user.getFriends&user=protoactor&format=json'
			)
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(friendsRes.status).toBe(200);

		const personalTagsRes = await audioscrobblerGet({
			request: new Request(
				'https://fediscrobble.app/2.0/?method=user.getPersonalTags&user=protoactor&tag=electronic&taggingtype=artist&format=json'
			),
			url: new URL(
				'https://fediscrobble.app/2.0/?method=user.getPersonalTags&user=protoactor&tag=electronic&taggingtype=artist&format=json'
			)
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(personalTagsRes.status).toBe(200);

		const infoRes = await audioscrobblerGet({
			request: new Request(
				'https://fediscrobble.app/2.0/?method=artist.getInfo&artist=LB%20Artist&format=json'
			),
			url: new URL(
				'https://fediscrobble.app/2.0/?method=artist.getInfo&artist=LB%20Artist&format=json'
			)
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(infoRes.status).toBe(200);
		const infoBody = (await infoRes.json()) as { artist: { name: string } };
		expect(infoBody.artist.name).toBe('LB Artist');

		// XML mode emits real newlines, never literal \\n sequences
		for (const query of [
			'method=user.getRecentTracks&user=protoactor&limit=5',
			'method=user.getTopArtists&user=protoactor&period=overall',
			'method=user.getLovedTracks&user=protoactor',
			'method=user.getFriends&user=protoactor',
			'method=user.getPersonalTags&user=protoactor&tag=electronic&taggingtype=artist',
			'method=artist.getInfo&artist=LB%20Artist',
			'method=artist.getTags&artist=LFM%20Tag%20Artist'
		]) {
			const xmlRes = await audioscrobblerGet({
				request: new Request(`https://fediscrobble.app/2.0/?${query}`),
				url: new URL(`https://fediscrobble.app/2.0/?${query}`)
			} as Parameters<typeof audioscrobblerGet>[0]);
			expect(xmlRes.status, query).toBe(200);
			const xml = await xmlRes.text();
			expect(xml, `${query} real newline`).toContain('\n');
			expect(xml, `${query} no literal \\n`).not.toContain('\\n');
		}
	});

	it('advertises Wave 2 discovery endpoints in /.well-known/fediscrobble', async () => {
		const res = await getWellKnown({
			url: new URL('https://fediscrobble.app/.well-known/fediscrobble')
		} as Parameters<typeof getWellKnown>[0]);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			tags: { global_cloud: string; tag_detail: string };
			musicbrainz: { search: string; lookup: string };
			edit_rules: string;
			reports: { charts: string; activity: string; report: string; neighbors: string };
		};
		expect(body.tags.global_cloud).toContain('/api/v1/tags');
		expect(body.musicbrainz.lookup).toContain('/api/v1/musicbrainz/lookup');
		expect(body.edit_rules).toContain('/api/edit-rules');
		expect(body.reports.neighbors).toContain('/neighbors');
	});
});
