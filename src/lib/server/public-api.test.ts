import { inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { actors, localAccounts, scrobbles } from './db/schema';
import { recordScrobble, updateNowPlaying } from './scrobble';
import { buildPublicReadCacheHeaders } from './public-api';
import { closeAllPublicStreams, getStreamSubscriberCount } from './stream';
import { stopWeeklyDigestScheduler } from './scheduler';
import {
	GET as getWellKnown,
	OPTIONS as optionsWellKnown
} from '../../routes/.well-known/fediscrobble/+server';
import { GET as getNowPlaying } from '../../routes/api/v1/actors/[handle]/now-playing/+server';
import { GET as getTop } from '../../routes/api/v1/actors/[handle]/top/+server';
import { GET as getBadge } from '../../routes/api/v1/actors/[handle]/badge.svg/+server';
import { GET as getCollagePng } from '../../routes/api/v1/actors/[handle]/collage.png/+server';
import { GET as getStream } from '../../routes/api/v1/stream/listens/+server';

let apiActorId: string;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/apiuser',
			handle: '@apiuser@fediscrobble.app',
			displayName: 'API Listener',
			isLocal: true
		})
		.returning({ id: actors.id });

	apiActorId = actor.id;
	await db.insert(localAccounts).values({
		actorId: apiActorId,
		username: 'apiuser',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@apiuser',
		accessToken: 'tok_api'
	});

	await recordScrobble(apiActorId, {
		artistName: 'Coheed & Cambria',
		trackName: 'Welcome Home',
		albumName: 'Good Apollo',
		visibility: 'public',
		skipFederation: true
	});
	await recordScrobble(apiActorId, {
		artistName: 'Private Artist',
		trackName: 'Private Song',
		albumName: 'Private Album',
		visibility: 'followers',
		skipFederation: true
	});
	await updateNowPlaying(apiActorId, {
		artistName: 'Coheed & Cambria',
		trackName: 'A Favor House Atlantic <Live>',
		albumName: 'In Keeping Secrets',
		durationMs: 240_000
	});
});

describe('CORS read API, discovery file, SVG badge, and SSE stream', () => {
	it('serves /.well-known/fediscrobble with CORS headers', async () => {
		const preflight = await optionsWellKnown({} as Parameters<typeof optionsWellKnown>[0]);
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get('access-control-allow-origin')).toBe('*');

		const res = await getWellKnown({
			url: new URL('https://fediscrobble.app/.well-known/fediscrobble')
		} as Parameters<typeof getWellKnown>[0]);
		expect(res.status).toBe(200);
		expect(res.headers.get('access-control-allow-origin')).toBe('*');
		const body = (await res.json()) as {
			software: string;
			endpoint: string;
			listenbrainz_api: string;
			stream: string;
		};
		expect(body.software).toBe('fediscrobble');
		expect(body.stream).toContain('/api/v1/stream/listens');
	});

	it('serves /api/v1/actors/{handle}/now-playing and /top with CORS and visibility filtering', async () => {
		const npRes = await getNowPlaying({
			params: { handle: '@apiuser@fediscrobble.app' },
			url: new URL('https://fediscrobble.app/api/v1/actors/@apiuser@fediscrobble.app/now-playing')
		} as Parameters<typeof getNowPlaying>[0]);

		expect(npRes.status).toBe(200);
		expect(npRes.headers.get('access-control-allow-origin')).toBe('*');
		const np = (await npRes.json()) as { playing: boolean; track: string; artist: string };
		expect(np.playing).toBe(true);
		expect(np.artist).toBe('Coheed & Cambria');
		expect(np.track).toBe('A Favor House Atlantic <Live>');

		const topRes = await getTop({
			params: { handle: 'apiuser' },
			url: new URL('https://fediscrobble.app/api/v1/actors/apiuser/top?period=all')
		} as Parameters<typeof getTop>[0]);

		expect(topRes.status).toBe(200);
		expect(topRes.headers.get('access-control-allow-origin')).toBe('*');
		const top = (await topRes.json()) as {
			total_scrobbles: number;
			top_artists: Array<{ artist: string; plays: number }>;
		};
		expect(top.total_scrobbles).toBe(1);
		expect(top.top_artists.map((a) => a.artist)).toEqual(['Coheed & Cambria']);
	});

	it('renders an XML-escaped SVG badge for live now playing', async () => {
		const res = await getBadge({
			params: { handle: 'apiuser' }
		} as Parameters<typeof getBadge>[0]);

		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('image/svg+xml');
		expect(res.headers.get('access-control-allow-origin')).toBe('*');
		expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
		expect(res.headers.get('content-security-policy')).toContain('sandbox');
		const svg = await res.text();
		expect(svg).toContain('<svg');
		expect(svg).toContain('LISTENING');
		expect(svg).toContain('Coheed &amp; Cambria');
		expect(svg).toContain('&lt;Live&gt;');
	});

	it('streams public listens via SSE and excludes followers-only plays', async () => {
		const abort = new AbortController();
		const req = new Request('https://fediscrobble.app/api/v1/stream/listens', {
			signal: abort.signal
		});
		const res = await getStream({
			request: req,
			url: new URL(req.url)
		} as Parameters<typeof getStream>[0]);

		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('text/event-stream');
		expect(res.headers.get('access-control-allow-origin')).toBe('*');

		const reader = res.body!.getReader();
		const decoder = new TextDecoder();

		const firstChunk = await reader.read();
		expect(decoder.decode(firstChunk.value)).toContain('event: hello');

		// Followers-only play should NOT emit
		await recordScrobble(apiActorId, {
			artistName: 'Quiet Artist',
			trackName: 'Secret Stream Track',
			visibility: 'followers',
			skipFederation: true
		});

		// Public play SHOULD emit
		await recordScrobble(apiActorId, {
			artistName: 'Rise Against',
			trackName: 'Savior',
			albumName: 'Appeal to Reason',
			visibility: 'public',
			skipFederation: true
		});

		const nextChunk = await reader.read();
		const text = decoder.decode(nextChunk.value);
		expect(text).toContain('event: listen');
		expect(text).toContain('Savior');
		expect(text).not.toContain('Secret Stream Track');

		abort.abort();
		await reader.cancel();
	});

	it('hides followers-only nowPlaying on public endpoints and handles Unicode album names in X-Alt-Text', async () => {
		const [privActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/privnp',
				handle: '@privnp@fediscrobble.app',
				displayName: 'Private Listener',
				isLocal: true
			})
			.returning({ id: actors.id });

		await db.insert(localAccounts).values({
			actorId: privActor.id,
			username: 'privnp',
			instanceDomain: 'dmv.community',
			mastodonActorUri: 'https://dmv.community/@privnp',
			accessToken: 'tok_priv',
			defaultVisibility: 'followers'
		});

		await updateNowPlaying(privActor.id, {
			artistName: 'Guilty Pleasure',
			trackName: 'Secret Track',
			visibility: 'followers'
		});

		const npRes = await getNowPlaying({
			params: { handle: 'privnp' },
			url: new URL('https://fediscrobble.app/api/v1/actors/privnp/now-playing')
		} as Parameters<typeof getNowPlaying>[0]);
		const npBody = (await npRes.json()) as { playing: boolean; track: string | null };
		expect(npBody.playing).toBe(false);
		expect(npBody.track).toBeNull();

		const badgeRes = await getBadge({
			params: { handle: 'privnp' }
		} as Parameters<typeof getBadge>[0]);
		expect(await badgeRes.text()).not.toContain('Secret Track');

		// Unicode album title should not crash X-Alt-Text header generation
		await recordScrobble(privActor.id, {
			artistName: 'Sigur Rós',
			trackName: 'Svefn-g-englar',
			albumName: 'Ágætis byrjun — 東京',
			visibility: 'public',
			skipFederation: true
		});

		const collageRes = await getCollagePng({
			params: { handle: 'privnp' },
			url: new URL('https://fediscrobble.app/api/v1/actors/privnp/collage.png?size=3&period=7d')
		} as Parameters<typeof getCollagePng>[0]);
		expect(collageRes.status).toBe(200);
		expect(collageRes.headers.get('x-alt-text')).toContain('Sigur Ros');
	});

	it('isolates SSE per-IP limits across distinct client IPs and closes streams cleanly on shutdown', async () => {
		const openStreamForIp = (ip: string) => {
			const req = new Request('https://fediscrobble.app/api/v1/stream/listens');
			return getStream({
				request: req,
				url: new URL(req.url),
				getClientAddress: () => ip
			} as Parameters<typeof getStream>[0]);
		};

		try {
			for (let i = 0; i < 10; i++) {
				const res = await openStreamForIp('203.0.113.1');
				expect(res.status).toBe(200);
			}

			const limited = await openStreamForIp('203.0.113.1');
			expect(limited.status).toBe(429);

			const otherIp = await openStreamForIp('203.0.113.2');
			expect(otherIp.status).toBe(200);
			expect(getStreamSubscriberCount()).toBe(11);

			const otherReader = otherIp.body!.getReader();
			const helloChunk = await otherReader.read();
			expect(helloChunk.done).toBe(false);

			closeAllPublicStreams();
			expect(getStreamSubscriberCount()).toBe(0);

			const eofChunk = await otherReader.read();
			expect(eofChunk.done).toBe(true);

			// Per-IP slot should be freed immediately after shutdown close
			const reconnected = await openStreamForIp('203.0.113.1');
			expect(reconnected.status).toBe(200);
			expect(getStreamSubscriberCount()).toBe(1);
		} finally {
			closeAllPublicStreams();
			stopWeeklyDigestScheduler();
		}

		expect(getStreamSubscriberCount()).toBe(0);
	});

	it('supports 90d, 180d, and 1y periods on /api/v1/actors/{handle}/top and falls back to 7d on invalid values', async () => {
		const dayMs = 24 * 60 * 60 * 1000;
		const now = Date.now();

		await recordScrobble(apiActorId, {
			artistName: 'Quarter Artist',
			trackName: 'Quarter Track',
			albumName: 'Quarter Album',
			listenedAt: new Date(now - 60 * dayMs),
			visibility: 'public',
			skipFederation: true,
			skipStream: true
		});
		await recordScrobble(apiActorId, {
			artistName: 'HalfYear Artist',
			trackName: 'HalfYear Track',
			albumName: 'HalfYear Album',
			listenedAt: new Date(now - 150 * dayMs),
			visibility: 'public',
			skipFederation: true,
			skipStream: true
		});
		await recordScrobble(apiActorId, {
			artistName: 'Year Artist',
			trackName: 'Year Track',
			albumName: 'Year Album',
			listenedAt: new Date(now - 300 * dayMs),
			visibility: 'public',
			skipFederation: true,
			skipStream: true
		});

		const fetchTop = async (periodQuery: string) => {
			const res = await getTop({
				params: { handle: 'apiuser' },
				url: new URL(`https://fediscrobble.app/api/v1/actors/apiuser/top?period=${periodQuery}`)
			} as Parameters<typeof getTop>[0]);
			expect(res.status).toBe(200);
			return (await res.json()) as {
				period: string;
				top_artists: Array<{ artist: string; plays: number }>;
				top_tracks: Array<{ track: string; artist: string; plays: number }>;
			};
		};

		const top90d = await fetchTop('90d');
		expect(top90d.period).toBe('90d');
		expect(top90d.top_artists.map((a) => a.artist)).toContain('Quarter Artist');
		expect(top90d.top_artists.map((a) => a.artist)).not.toContain('HalfYear Artist');

		const top180d = await fetchTop('180d');
		expect(top180d.period).toBe('180d');
		expect(top180d.top_artists.map((a) => a.artist)).toContain('HalfYear Artist');
		expect(top180d.top_artists.map((a) => a.artist)).not.toContain('Year Artist');
		expect(top180d.top_tracks.map((t) => t.track)).toContain('HalfYear Track');

		const top1y = await fetchTop('1y');
		expect(top1y.period).toBe('1y');
		expect(top1y.top_artists.map((a) => a.artist)).toContain('Year Artist');

		const topInvalid = await fetchTop('bogus');
		expect(topInvalid.period).toBe('7d');
		expect(topInvalid.top_artists.map((a) => a.artist)).not.toContain('Quarter Artist');
	});

	it('includes Vary: Authorization, Cookie on both public and authenticated cache headers', () => {
		const pub = buildPublicReadCacheHeaders(false, 60);
		expect(pub['Cache-Control']).toBe('public, max-age=60');
		expect(pub.Vary).toBe('Authorization, Cookie');

		const priv = buildPublicReadCacheHeaders(true, 60);
		expect(priv['Cache-Control']).toBe('private, no-store');
		expect(priv.Vary).toBe('Authorization, Cookie');
	});

	it('matches completion-timestamp Spotify/Plex long tracks on /at and returns listen_url', async () => {
		const { GET: getAt } = await import('../../routes/api/v1/actors/[handle]/at/+server');
		const endTime = new Date('2026-08-01T15:12:00Z');
		await recordScrobble(apiActorId, {
			artistName: 'Godspeed You! Black Emperor',
			trackName: 'Sleep',
			albumName: 'Lift Your Skinny Fists',
			durationMs: 12 * 60 * 1000,
			listenedAt: endTime,
			source: 'spotify',
			visibility: 'public',
			skipFederation: true,
			skipStream: true
		});

		const duringRes = await getAt({
			params: { handle: 'apiuser' },
			url: new URL('https://fediscrobble.app/api/v1/actors/apiuser/at?ts=2026-08-01T15:03:00Z')
		} as Parameters<typeof getAt>[0]);
		expect(duringRes.status).toBe(200);
		const duringJson = (await duringRes.json()) as {
			matched: boolean;
			track: string | null;
			listen_url?: string | null;
		};
		expect(duringJson.matched).toBe(true);
		expect(duringJson.track).toBe('Sleep');
		expect(duringJson.listen_url).toContain('/users/apiuser/listens/');

		const afterRes = await getAt({
			params: { handle: 'apiuser' },
			url: new URL('https://fediscrobble.app/api/v1/actors/apiuser/at?ts=2026-08-01T15:18:00Z')
		} as Parameters<typeof getAt>[0]);
		const afterJson = (await afterRes.json()) as { matched: boolean };
		expect(afterJson.matched).toBe(false);
	});

	it('emits SSE event ids and gives Last-Event-ID precedence over ?replay=N including same-ms ties', async () => {
		const baseTime = new Date(Date.now() + 60_000);
		const laterTime = new Date(baseTime.getTime() + 1_000);
		const insertedIds = [
			'sse-a-tie-before',
			'sse-b-anchor',
			'sse-c-tie-after',
			'sse-d-private',
			'sse-e-later'
		];

		await db.insert(scrobbles).values([
			{
				id: 'sse-a-tie-before',
				actorId: apiActorId,
				trackName: 'Tie Before',
				artistName: 'SSE Artist',
				normalizedArtistKey: 'sse artist',
				normalizedTrackKey: 'sse artist::tie before',
				visibility: 'public',
				listenedAt: baseTime
			},
			{
				id: 'sse-b-anchor',
				actorId: apiActorId,
				trackName: 'Anchor Track',
				artistName: 'SSE Artist',
				normalizedArtistKey: 'sse artist',
				normalizedTrackKey: 'sse artist::anchor track',
				visibility: 'public',
				listenedAt: baseTime
			},
			{
				id: 'sse-c-tie-after',
				actorId: apiActorId,
				trackName: 'Tie After',
				artistName: 'SSE Artist',
				normalizedArtistKey: 'sse artist',
				normalizedTrackKey: 'sse artist::tie after',
				visibility: 'public',
				listenedAt: baseTime
			},
			{
				id: 'sse-d-private',
				actorId: apiActorId,
				trackName: 'Private Later',
				artistName: 'SSE Artist',
				normalizedArtistKey: 'sse artist',
				normalizedTrackKey: 'sse artist::private later',
				visibility: 'followers',
				listenedAt: laterTime
			},
			{
				id: 'sse-e-later',
				actorId: apiActorId,
				trackName: 'Public Later',
				artistName: 'SSE Artist',
				normalizedArtistKey: 'sse artist',
				normalizedTrackKey: 'sse artist::public later',
				visibility: 'public',
				listenedAt: laterTime
			}
		]);

		try {
			const abort = new AbortController();
			const req = new Request('https://fediscrobble.app/api/v1/stream/listens?replay=5', {
				headers: { 'Last-Event-ID': 'sse-b-anchor' },
				signal: abort.signal
			});
			const res = await getStream({
				request: req,
				url: new URL(req.url)
			} as Parameters<typeof getStream>[0]);
			expect(res.status).toBe(200);

			const reader = res.body!.getReader();
			const decoder = new TextDecoder();
			let combined = '';
			while (combined.split('event: listen').length - 1 < 2) {
				const chunk = await reader.read();
				if (chunk.done) break;
				combined += decoder.decode(chunk.value);
			}

			expect(combined).toContain('id: sse-c-tie-after\nevent: listen');
			expect(combined).toContain('Tie After');
			expect(combined).toContain('id: sse-e-later\nevent: listen');
			expect(combined).toContain('Public Later');
			expect(combined).not.toContain('Tie Before');
			expect(combined).not.toContain('Anchor Track');
			expect(combined).not.toContain('Private Later');
			expect(combined.indexOf('sse-c-tie-after')).toBeLessThan(combined.indexOf('sse-e-later'));

			abort.abort();
			await reader.cancel();
		} finally {
			closeAllPublicStreams();
			await db.delete(scrobbles).where(inArray(scrobbles.id, insertedIds));
		}
	});
});
