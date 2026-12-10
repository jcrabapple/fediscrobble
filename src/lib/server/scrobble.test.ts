import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { generateScrobbleToken, hashScrobbleToken } from './auth';
import { getProfileStats, recordScrobble, updateNowPlaying } from './scrobble';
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
});
