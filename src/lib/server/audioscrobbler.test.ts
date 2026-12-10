import { beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { generateScrobbleToken, hashScrobbleToken } from './auth';
import { POST as audioscrobblerPost, GET as audioscrobblerGet } from '../../routes/2.0/+server';

let lfmToken: string;

beforeAll(async () => {
	lfmToken = generateScrobbleToken();
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/lfmuser',
			handle: '@lfmuser@fediscrobble.app',
			displayName: 'Legacy Scrobbler',
			isLocal: true
		})
		.returning({ id: actors.id });

	await db.insert(localAccounts).values({
		actorId: actor.id,
		username: 'lfmuser',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@lfmuser',
		accessToken: 'tok_lfm',
		scrobbleTokenHash: hashScrobbleToken(lfmToken)
	});
});

function makeFormRequest(fields: Record<string, string>) {
	const body = new URLSearchParams(fields).toString();
	return new Request('https://fediscrobble.app/2.0/', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body
	});
}

describe('Legacy Last.fm Audioscrobbler /2.0/ endpoint', () => {
	it('authenticates via auth.getMobileSession and rejects invalid credentials', async () => {
		const badReq = makeFormRequest({
			method: 'auth.getMobileSession',
			username: 'lfmuser',
			password: 'wrong_password',
			format: 'json'
		});
		const badRes = await audioscrobblerPost({
			request: badReq,
			url: new URL(badReq.url)
		} as Parameters<typeof audioscrobblerPost>[0]);
		expect(badRes.status).toBe(401);

		const okReq = makeFormRequest({
			method: 'auth.getMobileSession',
			username: 'lfmuser',
			password: lfmToken,
			format: 'json'
		});
		const okRes = await audioscrobblerPost({
			request: okReq,
			url: new URL(okReq.url)
		} as Parameters<typeof audioscrobblerPost>[0]);
		expect(okRes.status).toBe(200);
		const body = (await okRes.json()) as { session: { name: string; key: string } };
		expect(body.session.name).toBe('lfmuser');
		expect(body.session.key).toMatch(/^lfm_/);
	});

	it('handles track.updateNowPlaying, indexed track.scrobble batches, XML output, and dedup', async () => {
		const authReq = makeFormRequest({
			method: 'auth.getMobileSession',
			username: 'lfmuser',
			password: lfmToken,
			format: 'json'
		});
		const authRes = await audioscrobblerPost({
			request: authReq,
			url: new URL(authReq.url)
		} as Parameters<typeof audioscrobblerPost>[0]);
		const { session } = (await authRes.json()) as { session: { key: string } };

		// XML updateNowPlaying
		const npReq = makeFormRequest({
			method: 'track.updateNowPlaying',
			sk: session.key,
			artist: 'Interpol',
			track: 'Obstacle 1',
			album: 'Turn On the Bright Lights',
			duration: '251'
		});
		const npRes = await audioscrobblerPost({
			request: npReq,
			url: new URL(npReq.url)
		} as Parameters<typeof audioscrobblerPost>[0]);
		expect(npRes.status).toBe(200);
		expect(npRes.headers.get('content-type')).toContain('application/xml');
		expect(await npRes.text()).toContain('<lfm status="ok">');

		// Batch scrobble (with 1 duplicate within +/-120s)
		const ts = Math.floor(new Date('2026-12-06T18:00:00Z').getTime() / 1000);
		const scrobbleReq = makeFormRequest({
			method: 'track.scrobble',
			sk: session.key,
			format: 'json',
			'artist[0]': 'Interpol',
			'track[0]': 'Obstacle 1',
			'album[0]': 'Turn On the Bright Lights',
			'timestamp[0]': String(ts),
			'artist[1]': 'Interpol',
			'track[1]': 'Obstacle 1',
			'album[1]': 'Turn On the Bright Lights',
			'timestamp[1]': String(ts + 45),
			'artist[2]': 'Interpol',
			'track[2]': 'PDA',
			'album[2]': 'Turn On the Bright Lights',
			'timestamp[2]': String(ts + 300)
		});
		const scrobbleRes = await audioscrobblerPost({
			request: scrobbleReq,
			url: new URL(scrobbleReq.url)
		} as Parameters<typeof audioscrobblerPost>[0]);
		expect(scrobbleRes.status).toBe(200);
		const scrobbleBody = (await scrobbleRes.json()) as {
			scrobbles: { '@attr': { accepted: number; ignored: number } };
		};
		expect(scrobbleBody.scrobbles['@attr']).toEqual({ accepted: 2, ignored: 1 });

		// user.getInfo via GET
		const infoUrl = new URL(
			'https://fediscrobble.app/2.0/?method=user.getInfo&user=lfmuser&format=json'
		);
		const infoRes = await audioscrobblerGet({
			request: new Request(infoUrl),
			url: infoUrl
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(infoRes.status).toBe(200);
		const infoBody = (await infoRes.json()) as { user: { name: string; playcount: string } };
		expect(infoBody.user.name).toBe('lfmuser');
		expect(Number(infoBody.user.playcount)).toBeGreaterThanOrEqual(2);

		// Mutating/auth methods via GET must be rejected with 405
		const getAuthUrl = new URL(
			'https://fediscrobble.app/2.0/?method=auth.getMobileSession&username=lfmuser&password=secret&format=json'
		);
		const getAuthRes = await audioscrobblerGet({
			request: new Request(getAuthUrl),
			url: getAuthUrl
		} as Parameters<typeof audioscrobblerGet>[0]);
		expect(getAuthRes.status).toBe(405);

		// Unsupported method returns Last.fm error code 3
		const badMethodReq = makeFormRequest({ method: 'does.not.exist', format: 'json' });
		const badMethodRes = await audioscrobblerPost({
			request: badMethodReq,
			url: new URL(badMethodReq.url)
		} as Parameters<typeof audioscrobblerPost>[0]);
		expect(((await badMethodRes.json()) as { error: number }).error).toBe(3);
	});
});
