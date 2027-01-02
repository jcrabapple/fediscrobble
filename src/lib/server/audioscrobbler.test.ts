import { beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, scrobbles } from './db/schema';
import { generateScrobbleToken, hashScrobbleToken } from './auth';
import { registerScrobbleFederationHook } from './scrobble';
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

	it('commits a 50-track batch in one transaction, returns before federation completes, and skips duplicates', async () => {
		const prevDisable = process.env.FEDISCROBBLE_DISABLE_FEDERATION;
		process.env.FEDISCROBBLE_DISABLE_FEDERATION = '0';

		let releaseFederation!: () => void;
		const federationGate = new Promise<void>((resolve) => {
			releaseFederation = resolve;
		});
		let federationFinished = false;
		const federatedPayloads: Array<{ scrobbleId: string; trackName: string }> = [];

		const restoreHook = registerScrobbleFederationHook(
			async (payload) => {
				await federationGate;
				return `https://fediscrobble.app/users/lfmuser/listens/${payload.scrobbleId}`;
			},
			async (payloads) => {
				for (const p of payloads) {
					federatedPayloads.push({ scrobbleId: p.scrobbleId, trackName: p.trackName });
				}
				await federationGate;
				federationFinished = true;
				return payloads.map((p) => ({
					scrobbleId: p.scrobbleId,
					apActivityUri: `https://fediscrobble.app/users/lfmuser/listens/${p.scrobbleId}`
				}));
			}
		);

		const txSpy = vi.spyOn(db, 'transaction');

		try {
			const baseSec = Math.floor(new Date('2026-07-01T12:00:00Z').getTime() / 1000);
			const fields: Record<string, string> = {
				method: 'track.scrobble',
				sk: lfmToken,
				format: 'json'
			};
			// 48 unique tracks + 2 duplicates (index 1 duplicates index 0; index 25 duplicates index 24)
			for (let i = 0; i < 50; i++) {
				const isDup = i === 1 || i === 25;
				const trackIdx = isDup ? i - 1 : i;
				const ts = isDup ? baseSec + (i - 1) * 300 + 30 : baseSec + i * 300;
				fields[`artist[${i}]`] = `Batch50 Artist ${trackIdx % 5}`;
				fields[`track[${i}]`] = `Batch50 Track ${trackIdx}`;
				fields[`album[${i}]`] = `Batch50 Album ${trackIdx % 3}`;
				fields[`timestamp[${i}]`] = String(ts);
			}

			const req = makeFormRequest(fields);
			const res = await audioscrobblerPost({
				request: req,
				url: new URL(req.url)
			} as Parameters<typeof audioscrobblerPost>[0]);

			expect(res.status).toBe(200);
			// Must return immediately before background federation finishes
			expect(federationFinished).toBe(false);
			// Must commit all 50 tracks in a single IMMEDIATE transaction
			expect(txSpy).toHaveBeenCalledTimes(1);

			const body = (await res.json()) as {
				scrobbles: {
					'@attr': { accepted: number; ignored: number };
					scrobble: Array<{
						track: { '#text': string };
						ignoredMessage: { code: string; '#text': string };
					}>;
				};
			};
			expect(body.scrobbles['@attr']).toEqual({ accepted: 48, ignored: 2 });
			expect(body.scrobbles.scrobble).toHaveLength(50);
			expect(body.scrobbles.scrobble[0]?.ignoredMessage['#text']).toBe('');
			expect(body.scrobbles.scrobble[1]?.ignoredMessage['#text']).toBe(
				'Duplicate within dedup window'
			);
			expect(body.scrobbles.scrobble[24]?.ignoredMessage['#text']).toBe('');
			expect(body.scrobbles.scrobble[25]?.ignoredMessage['#text']).toBe(
				'Duplicate within dedup window'
			);

			// Release background federation and wait for async apActivityUri persistence
			releaseFederation();
			await vi.waitFor(async () => {
				expect(federationFinished).toBe(true);
				expect(federatedPayloads).toHaveLength(48);
				const firstId = federatedPayloads[0].scrobbleId;
				const [row] = await db
					.select({ apActivityUri: scrobbles.apActivityUri })
					.from(scrobbles)
					.where(eq(scrobbles.id, firstId));
				expect(row?.apActivityUri).toBe(
					`https://fediscrobble.app/users/lfmuser/listens/${firstId}`
				);
			});
		} finally {
			releaseFederation();
			txSpy.mockRestore();
			restoreHook();
			if (prevDisable === undefined) {
				delete process.env.FEDISCROBBLE_DISABLE_FEDERATION;
			} else {
				process.env.FEDISCROBBLE_DISABLE_FEDERATION = prevDisable;
			}
		}
	});

	it('preserves exact XML ordering and duplicate messages for mixed track.scrobble batches', async () => {
		const ts = Math.floor(new Date('2026-07-02T12:00:00Z').getTime() / 1000);
		const xmlReq = makeFormRequest({
			method: 'track.scrobble',
			sk: lfmToken,
			'artist[0]': 'Alvvays',
			'track[0]': 'Archie, Marry Me',
			'album[0]': 'Alvvays',
			'timestamp[0]': String(ts),
			'artist[1]': 'Alvvays',
			'track[1]': 'Archie, Marry Me',
			'album[1]': 'Alvvays',
			'timestamp[1]': String(ts + 60),
			'artist[2]': 'Alvvays',
			'track[2]': 'Adult Diversion',
			'album[2]': 'Alvvays',
			'timestamp[2]': String(ts + 300)
		});

		const res = await audioscrobblerPost({
			request: xmlReq,
			url: new URL(xmlReq.url)
		} as Parameters<typeof audioscrobblerPost>[0]);

		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('application/xml');
		const xml = await res.text();
		expect(xml).toContain('<scrobbles accepted="2" ignored="1">');
		expect(xml).toContain(
			'<ignoredMessage code="0">Duplicate within dedup window</ignoredMessage>'
		);
		const firstIdx = xml.indexOf('Archie, Marry Me');
		const dupIdx = xml.indexOf('Duplicate within dedup window');
		const thirdIdx = xml.indexOf('Adult Diversion');
		expect(firstIdx).toBeGreaterThan(-1);
		expect(dupIdx).toBeGreaterThan(firstIdx);
		expect(thirdIdx).toBeGreaterThan(dupIdx);
	});

	it('allows accepted followers to view followers-only tracks in user.getrecenttracks', async () => {
		const { actors, apFollows, localAccounts, scrobbles } = await import('./db/schema');
		const { hashScrobbleToken } = await import('./auth');

		const [ownerActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/lfmowner',
				handle: '@lfmowner@fediscrobble.app',
				displayName: 'LFM Owner',
				isLocal: true
			})
			.returning();
		await db.insert(localAccounts).values({
			actorId: ownerActor.id,
			username: 'lfmowner',
			instanceDomain: 'dmv.community',
			mastodonActorUri: 'https://dmv.community/@lfmowner',
			accessToken: '',
			defaultVisibility: 'followers',
			requireFollowApproval: true
		});
		const followerToken = 'fs_lfm_follower_tok_1';
		const [followerActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/lfmfollower',
				handle: '@lfmfollower@fediscrobble.app',
				displayName: 'LFM Follower',
				isLocal: true
			})
			.returning();
		await db.insert(localAccounts).values({
			actorId: followerActor.id,
			username: 'lfmfollower',
			instanceDomain: 'dmv.community',
			mastodonActorUri: 'https://dmv.community/@lfmfollower',
			accessToken: '',
			scrobbleTokenHash: hashScrobbleToken(followerToken)
		});
		await db.insert(scrobbles).values({
			actorId: ownerActor.id,
			trackName: 'Private Encore',
			artistName: 'Secret Band',
			albumName: '',
			normalizedTrackKey: 'secret band::private encore',
			normalizedArtistKey: 'secret band',
			visibility: 'followers',
			source: 'audioscrobbler',
			listenedAt: new Date('2026-07-05T12:00:00Z')
		});

		// Stranger cannot see followers-only track
		const strangerReq = makeFormRequest({
			method: 'user.getRecentTracks',
			user: 'lfmowner',
			format: 'json'
		});
		const strangerRes = await audioscrobblerPost({
			request: strangerReq,
			url: new URL(strangerReq.url)
		} as Parameters<typeof audioscrobblerPost>[0]);
		expect(await strangerRes.text()).not.toContain('Private Encore');

		// Accepted follower can see followers-only track
		await db.insert(apFollows).values({
			followerActorId: followerActor.id,
			targetActorId: ownerActor.id,
			state: 'accepted'
		});
		const followerReq = makeFormRequest({
			method: 'user.getRecentTracks',
			user: 'lfmowner',
			sk: followerToken,
			format: 'json'
		});
		const followerRes = await audioscrobblerPost({
			request: followerReq,
			url: new URL(followerReq.url)
		} as Parameters<typeof audioscrobblerPost>[0]);
		expect(await followerRes.text()).toContain('Private Encore');
	});
});
