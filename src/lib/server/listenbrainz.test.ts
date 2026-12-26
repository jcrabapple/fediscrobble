import { beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { actors, apFollows, localAccounts } from './db/schema';
import { hashScrobbleToken } from './auth';
import { POST as submitListens } from '../../routes/1/submit-listens/+server';
import { GET as getListens } from '../../routes/1/user/[username]/listens/+server';
import { GET as getPlayingNow } from '../../routes/1/user/[username]/playing-now/+server';
import { GET as getListenCount } from '../../routes/1/user/[username]/listen-count/+server';
import { GET as getFollowing } from '../../routes/1/user/[username]/following/+server';
import { GET as getStatsMetric } from '../../routes/1/stats/user/[username]/[metric]/+server';
import { POST as deleteListen } from '../../routes/1/delete-listen/+server';
import { POST as postFeedback } from '../../routes/1/feedback/recording-feedback/+server';
import { GET as getFeedback } from '../../routes/1/feedback/user/[username]/get-feedback/+server';
import { GET as validateToken } from '../../routes/1/validate-token/+server';
import {
	authenticateLbPost,
	LB_CORS_HEADERS,
	lbError,
	lbJson,
	parseLbPagination,
	requireLbUser
} from './listenbrainz';
import { recordScrobble } from './scrobble';

const OWNER_TOKEN = 'fs_pano_owner_token_123';
let ownerActorId: string;

beforeAll(async () => {
	const [owner] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/panolistener',
			handle: '@panolistener@fediscrobble.app',
			displayName: 'Pano Listener',
			isLocal: true
		})
		.returning({ id: actors.id });

	ownerActorId = owner.id;
	await db.insert(localAccounts).values({
		actorId: ownerActorId,
		username: 'panolistener',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@panolistener',
		accessToken: 'tok_pano',
		scrobbleTokenHash: hashScrobbleToken(OWNER_TOKEN)
	});

	const [localFriend] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/localbuddy',
			handle: '@localbuddy@fediscrobble.app',
			displayName: 'Local Buddy',
			isLocal: true
		})
		.returning({ id: actors.id });

	await db.insert(localAccounts).values({
		actorId: localFriend.id,
		username: 'localbuddy',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@localbuddy',
		accessToken: 'tok_buddy'
	});

	const [remoteFriend] = await db
		.insert(actors)
		.values({
			uri: 'https://music.remote.social/users/carol',
			handle: '@carol@music.remote.social',
			displayName: 'Carol Remote',
			isLocal: false
		})
		.returning({ id: actors.id });

	await db.insert(apFollows).values([
		{
			followerActorId: ownerActorId,
			targetActorId: localFriend.id,
			state: 'accepted'
		},
		{
			followerActorId: ownerActorId,
			targetActorId: remoteFriend.id,
			state: 'accepted'
		}
	]);
});

describe('ListenBrainz v1 Pano Scrobbler read, stats, feedback, and delete APIs', () => {
	it('submits listens & playing_now with recording_msid and serves Scrobbles tab endpoints with visibility rules', async () => {
		const ts1 = 1_765_200_000;
		const ts2 = 1_765_200_600;

		const submitRes = await submitListens({
			request: new Request('https://fediscrobble.app/1/submit-listens', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `token ${OWNER_TOKEN}`
				},
				body: JSON.stringify({
					listen_type: 'single',
					payload: [
						{
							listened_at: ts1,
							track_metadata: {
								artist_name: 'STARSET',
								track_name: 'TokSik',
								release_name: 'TokSik - Single',
								additional_info: {
									duration_ms: 235_000,
									recording_mbid: '11111111-2222-3333-4444-555555555555',
									release_mbid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
									submission_client: 'Pano Scrobbler'
								}
							}
						}
					]
				})
			}),
			url: new URL('https://fediscrobble.app/1/submit-listens')
		} as Parameters<typeof submitListens>[0]);

		expect(submitRes.status).toBe(200);
		const submitBody = (await submitRes.json()) as {
			status: string;
			recording_msid: string | null;
		};
		expect(submitBody.status).toBe('ok');
		expect(submitBody.recording_msid).toBeTruthy();

		// Record a second public track WITH no album (tests releases chart non-null album filtering)
		await recordScrobble(ownerActorId, {
			artistName: 'Bilmuri',
			trackName: 'EMPTYHANDED',
			albumName: '',
			listenedAt: new Date(ts2 * 1000),
			visibility: 'public',
			skipFederation: true
		});

		// Record a followers-only track
		await recordScrobble(ownerActorId, {
			artistName: 'Sleep Token',
			trackName: 'The Summoning',
			albumName: 'Take Me Back To Eden',
			listenedAt: new Date((ts2 + 300) * 1000),
			visibility: 'followers',
			skipFederation: true
		});

		// Submit playing_now
		const npSubmitRes = await submitListens({
			request: new Request('https://fediscrobble.app/1/submit-listens?return_msid=true', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `token ${OWNER_TOKEN}`
				},
				body: JSON.stringify({
					listen_type: 'playing_now',
					payload: [
						{
							track_metadata: {
								artist_name: 'Sleep Token',
								track_name: 'Emergence',
								release_name: 'Even In Arcadia'
							}
						}
					]
				})
			}),
			url: new URL('https://fediscrobble.app/1/submit-listens?return_msid=true')
		} as Parameters<typeof submitListens>[0]);
		const npSubmitBody = (await npSubmitRes.json()) as {
			status: string;
			recording_msid: string | null;
		};
		expect(npSubmitBody.status).toBe('ok');
		expect(npSubmitBody.recording_msid).toBeTruthy();

		// Anonymous caller only sees 2 public listens
		const anonCountRes = await getListenCount({
			params: { username: 'panolistener' },
			request: new Request('https://fediscrobble.app/1/user/panolistener/listen-count'),
			url: new URL('https://fediscrobble.app/1/user/panolistener/listen-count')
		} as Parameters<typeof getListenCount>[0]);
		expect(((await anonCountRes.json()) as { payload: { count: number } }).payload.count).toBe(2);

		// Authenticated owner sees all 3 listens
		const ownerCountRes = await getListenCount({
			params: { username: 'panolistener' },
			request: new Request('https://fediscrobble.app/1/user/panolistener/listen-count', {
				headers: { Authorization: `token ${OWNER_TOKEN}` }
			}),
			url: new URL('https://fediscrobble.app/1/user/panolistener/listen-count')
		} as Parameters<typeof getListenCount>[0]);
		expect(((await ownerCountRes.json()) as { payload: { count: number } }).payload.count).toBe(3);

		// Listens endpoint returns exact Pano Scrobbler schema with timestamps in seconds
		const listensRes = await getListens({
			params: { username: 'panolistener' },
			request: new Request('https://fediscrobble.app/1/user/panolistener/listens?count=10', {
				headers: { Authorization: `token ${OWNER_TOKEN}` }
			}),
			url: new URL('https://fediscrobble.app/1/user/panolistener/listens?count=10')
		} as Parameters<typeof getListens>[0]);
		expect(listensRes.status).toBe(200);
		const listensJson = (await listensRes.json()) as {
			payload: {
				count: number;
				latest_listen_ts: number | null;
				oldest_listen_ts: number | null;
				listens: Array<{
					listened_at: number | null;
					recording_msid: string | null;
					track_metadata: {
						artist_name: string;
						track_name: string;
						release_name: string | null;
						mbid_mapping: { recording_mbid: string | null; release_mbid: string | null } | null;
					};
				}>;
			};
		};
		expect(listensJson.payload.count).toBe(3);
		expect(listensJson.payload.oldest_listen_ts).toBe(ts1);
		expect(listensJson.payload.latest_listen_ts).toBe(ts2 + 300);
		const starsetEntry = listensJson.payload.listens.find(
			(l) => l.track_metadata.artist_name === 'STARSET'
		);
		expect(starsetEntry?.recording_msid).toBe(submitBody.recording_msid);
		expect(starsetEntry?.track_metadata.mbid_mapping?.recording_mbid).toBe(
			'11111111-2222-3333-4444-555555555555'
		);

		// Playing-now endpoint returns active track with matching synthetic msid
		const npRes = await getPlayingNow({
			params: { username: 'panolistener' },
			request: new Request('https://fediscrobble.app/1/user/panolistener/playing-now'),
			url: new URL('https://fediscrobble.app/1/user/panolistener/playing-now')
		} as Parameters<typeof getPlayingNow>[0]);
		const npJson = (await npRes.json()) as {
			payload: {
				count: number;
				listens: Array<{
					playing_now: boolean | null;
					recording_msid: string | null;
					track_metadata: { track_name: string; artist_name: string };
				}>;
			};
		};
		expect(npJson.payload.count).toBe(1);
		expect(npJson.payload.listens[0]?.playing_now).toBe(true);
		expect(npJson.payload.listens[0]?.recording_msid).toBe(npSubmitBody.recording_msid);
		expect(npJson.payload.listens[0]?.track_metadata.track_name).toBe('Emergence');
	});

	it('serves Following and Charts (artists, releases, recordings, listening-activity) endpoints', async () => {
		const followRes = await getFollowing({
			params: { username: 'panolistener' },
			request: new Request('https://fediscrobble.app/1/user/panolistener/following'),
			url: new URL('https://fediscrobble.app/1/user/panolistener/following')
		} as Parameters<typeof getFollowing>[0]);
		expect(followRes.status).toBe(200);
		const followBody = (await followRes.json()) as { user: string; following: string[] };
		expect(followBody.user).toBe('panolistener');
		expect(followBody.following).toEqual(['carol@music.remote.social', 'localbuddy']);

		// Artists chart
		const artistsRes = await getStatsMetric({
			params: { username: 'panolistener', metric: 'artists' },
			request: new Request(
				'https://fediscrobble.app/1/stats/user/panolistener/artists?range=all_time',
				{ headers: { Authorization: `token ${OWNER_TOKEN}` } }
			),
			url: new URL('https://fediscrobble.app/1/stats/user/panolistener/artists?range=all_time')
		} as Parameters<typeof getStatsMetric>[0]);
		expect(artistsRes.status).toBe(200);
		const artistsBody = (await artistsRes.json()) as {
			payload: {
				total_artist_count: number | null;
				artists: Array<{ artist_name: string; listen_count: number }> | null;
			};
		};
		expect(artistsBody.payload.total_artist_count).toBe(3);
		expect(artistsBody.payload.artists?.length).toBe(3);

		// Releases chart excludes empty-album tracks so release_name is never null/empty
		const releasesRes = await getStatsMetric({
			params: { username: 'panolistener', metric: 'releases' },
			request: new Request(
				'https://fediscrobble.app/1/stats/user/panolistener/releases?range=all_time',
				{ headers: { Authorization: `token ${OWNER_TOKEN}` } }
			),
			url: new URL('https://fediscrobble.app/1/stats/user/panolistener/releases?range=all_time')
		} as Parameters<typeof getStatsMetric>[0]);
		const releasesBody = (await releasesRes.json()) as {
			payload: {
				total_release_count: number | null;
				releases: Array<{ release_name: string | null; artist_name: string }> | null;
			};
		};
		expect(releasesBody.payload.total_release_count).toBe(2);
		expect(releasesBody.payload.releases?.every((r) => Boolean(r.release_name))).toBe(true);

		// Recordings chart
		const recordingsRes = await getStatsMetric({
			params: { username: 'panolistener', metric: 'recordings' },
			request: new Request(
				'https://fediscrobble.app/1/stats/user/panolistener/recordings?range=all_time',
				{ headers: { Authorization: `token ${OWNER_TOKEN}` } }
			),
			url: new URL('https://fediscrobble.app/1/stats/user/panolistener/recordings?range=all_time')
		} as Parameters<typeof getStatsMetric>[0]);
		const recordingsBody = (await recordingsRes.json()) as {
			payload: {
				total_recording_count: number | null;
				recordings: Array<{ track_name: string | null; listen_count: number }> | null;
			};
		};
		expect(recordingsBody.payload.total_recording_count).toBe(3);
		expect(recordingsBody.payload.recordings?.every((r) => Boolean(r.track_name))).toBe(true);

		// Listening activity histogram
		const activityRes = await getStatsMetric({
			params: { username: 'panolistener', metric: 'listening-activity' },
			request: new Request(
				'https://fediscrobble.app/1/stats/user/panolistener/listening-activity?range=month',
				{ headers: { Authorization: `token ${OWNER_TOKEN}` } }
			),
			url: new URL(
				'https://fediscrobble.app/1/stats/user/panolistener/listening-activity?range=month'
			)
		} as Parameters<typeof getStatsMetric>[0]);
		expect(activityRes.status).toBe(200);
		const activityBody = (await activityRes.json()) as {
			payload: {
				from_ts: number;
				to_ts: number;
				listening_activity: Array<{
					from_ts: number;
					to_ts: number;
					listen_count: number;
					time_range: string;
				}>;
			};
		};
		expect(activityBody.payload.listening_activity.length).toBeGreaterThan(0);
	});

	it('supports loving/unloving tracks via feedback endpoints and deleting listens', async () => {
		const listensRes = await getListens({
			params: { username: 'panolistener' },
			request: new Request('https://fediscrobble.app/1/user/panolistener/listens?count=10', {
				headers: { Authorization: `token ${OWNER_TOKEN}` }
			}),
			url: new URL('https://fediscrobble.app/1/user/panolistener/listens?count=10')
		} as Parameters<typeof getListens>[0]);
		const listensBody = (await listensRes.json()) as {
			payload: {
				listens: Array<{
					listened_at: number;
					recording_msid: string;
					track_metadata: { track_name: string };
				}>;
			};
		};
		const toksik = listensBody.payload.listens.find(
			(l) => l.track_metadata.track_name === 'TokSik'
		)!;

		// Love track (score = 1)
		const loveRes = await postFeedback({
			request: new Request('https://fediscrobble.app/1/feedback/recording-feedback', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `token ${OWNER_TOKEN}`
				},
				body: JSON.stringify({
					recording_mbid: null,
					recording_msid: toksik.recording_msid,
					score: 1
				})
			}),
			url: new URL('https://fediscrobble.app/1/feedback/recording-feedback')
		} as Parameters<typeof postFeedback>[0]);
		expect(loveRes.status).toBe(200);

		const getLovedRes = await getFeedback({
			params: { username: 'panolistener' },
			request: new Request(
				'https://fediscrobble.app/1/feedback/user/panolistener/get-feedback?metadata=true'
			),
			url: new URL(
				'https://fediscrobble.app/1/feedback/user/panolistener/get-feedback?metadata=true'
			)
		} as Parameters<typeof getFeedback>[0]);
		expect(getLovedRes.status).toBe(200);
		const lovedBody = (await getLovedRes.json()) as {
			count: number;
			total_count: number;
			feedback: Array<{
				score: number;
				track_metadata: { artist_name: string; track_name: string } | null;
			}>;
		};
		expect(lovedBody.total_count).toBe(1);
		expect(lovedBody.feedback[0]?.score).toBe(1);
		expect(lovedBody.feedback[0]?.track_metadata?.track_name).toBe('TokSik');

		// Unlove track (score = 0)
		await postFeedback({
			request: new Request('https://fediscrobble.app/1/feedback/recording-feedback', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `token ${OWNER_TOKEN}`
				},
				body: JSON.stringify({
					recording_mbid: null,
					recording_msid: toksik.recording_msid,
					score: 0
				})
			}),
			url: new URL('https://fediscrobble.app/1/feedback/recording-feedback')
		} as Parameters<typeof postFeedback>[0]);

		const afterUnloveRes = await getFeedback({
			params: { username: 'panolistener' },
			request: new Request(
				'https://fediscrobble.app/1/feedback/user/panolistener/get-feedback?metadata=true'
			),
			url: new URL(
				'https://fediscrobble.app/1/feedback/user/panolistener/get-feedback?metadata=true'
			)
		} as Parameters<typeof getFeedback>[0]);
		expect(((await afterUnloveRes.json()) as { total_count: number }).total_count).toBe(0);

		// Delete listen
		const delRes = await deleteListen({
			request: new Request('https://fediscrobble.app/1/delete-listen', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `token ${OWNER_TOKEN}`
				},
				body: JSON.stringify({
					listened_at: toksik.listened_at,
					recording_msid: toksik.recording_msid
				})
			}),
			url: new URL('https://fediscrobble.app/1/delete-listen')
		} as Parameters<typeof deleteListen>[0]);
		expect(delRes.status).toBe(200);

		const afterDelCountRes = await getListenCount({
			params: { username: 'panolistener' },
			request: new Request('https://fediscrobble.app/1/user/panolistener/listen-count', {
				headers: { Authorization: `token ${OWNER_TOKEN}` }
			}),
			url: new URL('https://fediscrobble.app/1/user/panolistener/listen-count')
		} as Parameters<typeof getListenCount>[0]);
		expect(((await afterDelCountRes.json()) as { payload: { count: number } }).payload.count).toBe(
			2
		);
	});

	it('returns paginated loved tracks from getActorLikes', async () => {
		const { getActorLikes, recordLbFeedback } = await import('./listenbrainz');
		for (let i = 1; i <= 7; i += 1) {
			await recordLbFeedback({
				actorId: ownerActorId,
				recordingMbid: null,
				recordingMsid: null,
				score: 1,
				trackMetadata: {
					artist_name: 'Like Artist',
					track_name: `Liked Track ${i}`,
					release_name: 'Like Album'
				}
			});
		}

		const page1 = await getActorLikes(ownerActorId, { limit: 5, offset: 0 });
		expect(page1.totalCount).toBeGreaterThanOrEqual(7);
		expect(page1.items).toHaveLength(5);

		const page2 = await getActorLikes(ownerActorId, { limit: 5, offset: 5 });
		expect(page2.items.length).toBeGreaterThanOrEqual(2);
		expect(page2.items[0].normalizedTrackKey).not.toBe(page1.items[0].normalizedTrackKey);

		// Loving a followers-only track must hide it from anonymous callers
		const privTrack = await recordScrobble(ownerActorId, {
			artistName: 'Private Band',
			trackName: 'Secret Loved Song',
			albumName: 'Vault',
			visibility: 'followers',
			skipFederation: true
		});
		await postFeedback({
			request: new Request('https://fediscrobble.app/1/feedback/recording-feedback', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `token ${OWNER_TOKEN}`
				},
				body: JSON.stringify({
					recording_mbid: null,
					recording_msid: privTrack.scrobbleId,
					score: 1
				})
			}),
			url: new URL('https://fediscrobble.app/1/feedback/recording-feedback')
		} as Parameters<typeof postFeedback>[0]);

		const anonFbRes = await getFeedback({
			params: { username: 'panolistener' },
			request: new Request(
				'https://fediscrobble.app/1/feedback/user/panolistener/get-feedback?metadata=true&count=50'
			),
			url: new URL(
				'https://fediscrobble.app/1/feedback/user/panolistener/get-feedback?metadata=true&count=50'
			)
		} as Parameters<typeof getFeedback>[0]);
		const anonFbBody = (await anonFbRes.json()) as {
			feedback: Array<{ track_metadata: { track_name: string } | null }>;
		};
		expect(
			anonFbBody.feedback.some((f) => f.track_metadata?.track_name === 'Secret Loved Song')
		).toBe(false);

		const ownerFbRes = await getFeedback({
			params: { username: 'panolistener' },
			request: new Request(
				'https://fediscrobble.app/1/feedback/user/panolistener/get-feedback?metadata=true&count=50',
				{ headers: { Authorization: `token ${OWNER_TOKEN}` } }
			),
			url: new URL(
				'https://fediscrobble.app/1/feedback/user/panolistener/get-feedback?metadata=true&count=50'
			)
		} as Parameters<typeof getFeedback>[0]);
		const ownerFbBody = (await ownerFbRes.json()) as {
			feedback: Array<{ track_metadata: { track_name: string } | null }>;
		};
		expect(
			ownerFbBody.feedback.some((f) => f.track_metadata?.track_name === 'Secret Loved Song')
		).toBe(true);

		const anonLikes = await getActorLikes(ownerActorId, {
			limit: 50,
			includeFollowersOnly: false
		});
		expect(anonLikes.items.some((i) => i.trackName === 'Secret Loved Song')).toBe(false);
		const ownerLikes = await getActorLikes(ownerActorId, {
			limit: 50,
			includeFollowersOnly: true
		});
		expect(ownerLikes.items.some((i) => i.trackName === 'Secret Loved Song')).toBe(true);
	});

	it('paginates forward cleanly with min_ts and rejects listened_at: 0', async () => {
		const [pagActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/mintsuser',
				handle: '@mintsuser@fediscrobble.app',
				displayName: 'MinTs User',
				isLocal: true
			})
			.returning({ id: actors.id });
		await db.insert(localAccounts).values({
			actorId: pagActor.id,
			username: 'mintsuser',
			instanceDomain: 'dmv.community',
			mastodonActorUri: 'https://dmv.community/@mintsuser',
			accessToken: 'tok_mints'
		});

		const base = 1_765_000_000;
		for (let i = 1; i <= 5; i++) {
			await recordScrobble(pagActor.id, {
				artistName: 'Paging Band',
				trackName: `Track ${i}`,
				listenedAt: new Date((base + i * 300) * 1000),
				visibility: 'public',
				skipFederation: true
			});
		}

		// Requesting 2 listens strictly after Track 1 must return Track 3, Track 2 (not Track 5, Track 4)
		const minTsRes = await getListens({
			params: { username: 'mintsuser' },
			request: new Request(
				`https://fediscrobble.app/1/user/mintsuser/listens?min_ts=${base + 300}&count=2`
			),
			url: new URL(`https://fediscrobble.app/1/user/mintsuser/listens?min_ts=${base + 300}&count=2`)
		} as Parameters<typeof getListens>[0]);
		const minTsBody = (await minTsRes.json()) as {
			payload: { listens: Array<{ track_metadata: { track_name: string } }> };
		};
		expect(minTsBody.payload.listens.map((l) => l.track_metadata.track_name)).toEqual([
			'Track 3',
			'Track 2'
		]);

		// listened_at: 0 must be rejected with 400
		const zeroRes = await submitListens({
			request: new Request('https://fediscrobble.app/1/submit-listens', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `token ${OWNER_TOKEN}`
				},
				body: JSON.stringify({
					listen_type: 'single',
					payload: [
						{
							listened_at: 0,
							track_metadata: { artist_name: 'Epoch', track_name: 'Zero' }
						}
					]
				})
			}),
			url: new URL('https://fediscrobble.app/1/submit-listens')
		} as Parameters<typeof submitListens>[0]);
		expect(zeroRes.status).toBe(400);
	});
});

describe('ListenBrainz shared HTTP helpers', () => {
	it('lbJson and lbError attach LB_CORS_HEADERS and format responses', async () => {
		const okRes = lbJson({ status: 'ok' });
		expect(okRes.status).toBe(200);
		for (const [k, v] of Object.entries(LB_CORS_HEADERS)) {
			expect(okRes.headers.get(k)).toBe(v);
		}
		expect(await okRes.json()).toEqual({ status: 'ok' });

		const customRes = lbJson({ valid: false }, 401);
		expect(customRes.status).toBe(401);
		expect(await customRes.json()).toEqual({ valid: false });

		const errRes = lbError(404, 'Not found.');
		expect(errRes.status).toBe(404);
		for (const [k, v] of Object.entries(LB_CORS_HEADERS)) {
			expect(errRes.headers.get(k)).toBe(v);
		}
		expect(await errRes.json()).toEqual({ code: 404, error: 'Not found.' });
	});

	it('authenticateLbPost handles missing token, invalid token, invalid JSON, and valid requests', async () => {
		const url = new URL('https://fediscrobble.app/1/delete-listen');

		const missingRes = await authenticateLbPost(new Request(url, { method: 'POST' }), url);
		expect(missingRes).toBeInstanceOf(Response);
		if (missingRes instanceof Response) {
			expect(missingRes.status).toBe(401);
			expect(missingRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
			expect(await missingRes.json()).toEqual({
				code: 401,
				error: 'Missing authorization token.'
			});
		}

		const invalidTokRes = await authenticateLbPost(
			new Request(url, {
				method: 'POST',
				headers: { Authorization: 'token nope_invalid' },
				body: '{}'
			}),
			url
		);
		expect(invalidTokRes).toBeInstanceOf(Response);
		if (invalidTokRes instanceof Response) {
			expect(invalidTokRes.status).toBe(401);
			expect(await invalidTokRes.json()).toEqual({
				code: 401,
				error: 'Invalid authorization token.'
			});
		}

		const invalidJsonRes = await authenticateLbPost(
			new Request(url, {
				method: 'POST',
				headers: { Authorization: `token ${OWNER_TOKEN}` },
				body: '{not-json'
			}),
			url
		);
		expect(invalidJsonRes).toBeInstanceOf(Response);
		if (invalidJsonRes instanceof Response) {
			expect(invalidJsonRes.status).toBe(400);
			expect(await invalidJsonRes.json()).toEqual({
				code: 400,
				error: 'Invalid JSON body.'
			});
		}

		const validRes = await authenticateLbPost<{ recording_msid: string }>(
			new Request(url, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `token ${OWNER_TOKEN}`
				},
				body: JSON.stringify({ recording_msid: 'abc-123' })
			}),
			url
		);
		expect(validRes).not.toBeInstanceOf(Response);
		if (!(validRes instanceof Response)) {
			expect(validRes.caller.actor.id).toBe(ownerActorId);
			expect(validRes.body).toEqual({ recording_msid: 'abc-123' });
		}
	});

	it('requireLbUser resolves known users and returns 404 for unknown users', async () => {
		const missingUrl = new URL('https://fediscrobble.app/1/user/no_such_user/listens');
		const missingRes = await requireLbUser('no_such_user', new Request(missingUrl), missingUrl);
		expect(missingRes).toBeInstanceOf(Response);
		if (missingRes instanceof Response) {
			expect(missingRes.status).toBe(404);
			expect(missingRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
			expect(await missingRes.json()).toEqual({
				code: 404,
				error: 'Cannot find user: no_such_user'
			});
		}

		const okUrl = new URL('https://fediscrobble.app/1/user/panolistener/listens');
		const anonTarget = await requireLbUser('panolistener', new Request(okUrl), okUrl);
		expect(anonTarget).not.toBeInstanceOf(Response);
		if (!(anonTarget instanceof Response)) {
			expect(anonTarget.username).toBe('panolistener');
			expect(anonTarget.visibilities).toEqual(['public', 'unlisted']);
		}

		const ownerTarget = await requireLbUser(
			'panolistener',
			new Request(okUrl, { headers: { Authorization: `token ${OWNER_TOKEN}` } }),
			okUrl
		);
		expect(ownerTarget).not.toBeInstanceOf(Response);
		if (!(ownerTarget instanceof Response)) {
			expect(ownerTarget.visibilities).toEqual(['public', 'unlisted', 'followers']);
		}
	});

	it('parseLbPagination parses count and offset with defaults and fallbacks', () => {
		expect(parseLbPagination(new URL('https://fediscrobble.app/1/test'))).toEqual({
			count: 25,
			offset: 0
		});
		expect(
			parseLbPagination(new URL('https://fediscrobble.app/1/test'), { count: 50, offset: 10 })
		).toEqual({
			count: 50,
			offset: 10
		});
		expect(parseLbPagination(new URL('https://fediscrobble.app/1/test?count=15&offset=5'))).toEqual(
			{
				count: 15,
				offset: 5
			}
		);
		expect(parseLbPagination(new URL('https://fediscrobble.app/1/test?count=0&offset=-3'))).toEqual(
			{
				count: 25,
				offset: 0
			}
		);
		expect(
			parseLbPagination(new URL('https://fediscrobble.app/1/test?count=abc&offset=xyz'))
		).toEqual({
			count: 25,
			offset: 0
		});
		expect(parseLbPagination(new URL('https://fediscrobble.app/1/test?count=-1&offset=0'))).toEqual(
			{
				count: 25,
				offset: 0
			}
		);
	});

	it('validate-token preserves { code, message, valid } contract and stats checks metric before user lookup', async () => {
		const url = new URL('https://fediscrobble.app/1/validate-token');

		const missingRes = await validateToken({
			request: new Request(url),
			url
		} as Parameters<typeof validateToken>[0]);
		expect(missingRes.status).toBe(401);
		expect(missingRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
		expect(await missingRes.json()).toEqual({
			code: 401,
			message: 'Missing authorization token.',
			valid: false
		});

		const invalidRes = await validateToken({
			request: new Request(url, { headers: { Authorization: 'token wrong' } }),
			url
		} as Parameters<typeof validateToken>[0]);
		expect(invalidRes.status).toBe(401);
		expect(await invalidRes.json()).toEqual({
			code: 401,
			message: 'Token invalid.',
			valid: false
		});

		const validRes = await validateToken({
			request: new Request(url, { headers: { Authorization: `token ${OWNER_TOKEN}` } }),
			url
		} as Parameters<typeof validateToken>[0]);
		expect(validRes.status).toBe(200);
		expect(validRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
		expect(await validRes.json()).toEqual({
			code: 200,
			message: 'Token valid.',
			valid: true,
			user_name: 'panolistener'
		});

		// Invalid metric must fail with 404 before user lookup even for unknown user
		const badMetricUrl = new URL('https://fediscrobble.app/1/stats/user/nobody/invalid-metric');
		const badMetricRes = await getStatsMetric({
			params: { username: 'nobody', metric: 'invalid-metric' },
			request: new Request(badMetricUrl),
			url: badMetricUrl
		} as Parameters<typeof getStatsMetric>[0]);
		expect(badMetricRes.status).toBe(404);
		expect(await badMetricRes.json()).toEqual({
			code: 404,
			error: 'Unsupported stats endpoint: invalid-metric'
		});
	});
});
