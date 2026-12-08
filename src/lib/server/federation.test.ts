import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Audio, Move, PUBLIC_COLLECTION, Person } from '@fedify/vocab';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, apFollows, localAccounts, nowPlaying, relaySubscriptions } from './db/schema';
import {
	buildListenActivity,
	emitListenForScrobble,
	federation,
	handleIncomingMoveActivity,
	initiateAccountMove,
	parseIncomingListen,
	setActorAlsoKnownAs
} from './federation';
import { recordScrobble } from './scrobble';
import { assertPublicHttpUrl } from './url';
import { POST as postRelay } from '../../routes/api/relays/+server';
import { POST as postShareSpin } from '../../routes/api/share-spin/+server';

let actorId: string;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.snakepit.us/users/apuser',
			handle: '@apuser@fediscrobble.snakepit.us',
			displayName: 'AP Listener',
			featuredItemJson: JSON.stringify({
				type: 'album',
				title: 'Peripheral Vision',
				subtitle: 'Turnover'
			}),
			isLocal: true
		})
		.returning({ id: actors.id });

	actorId = actor.id;
	await db.insert(localAccounts).values({
		actorId,
		username: 'apuser',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@apuser',
		accessToken: 'tok_ap'
	});

	await recordScrobble(actorId, {
		artistName: 'Sleep Token',
		trackName: 'The Summoning',
		albumName: 'Take Me Back To Eden',
		durationMs: 395_000,
		visibility: 'public',
		skipFederation: true
	});
});

describe('Fedify ActivityPub endpoints & Listen(Audio) round-trip', () => {
	it('serves NodeInfo 2.1 metadata for fediscrobble', async () => {
		const res = await federation.fetch(
			new Request('https://fediscrobble.snakepit.us/nodeinfo/2.1', {
				headers: { Accept: 'application/json' }
			}),
			{ contextData: undefined }
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			software: { name: string; version: string };
			protocols: string[];
		};
		expect(body.software.name).toBe('fediscrobble');
		expect(body.protocols).toContain('activitypub');
	});

	it('resolves WebFinger, Person actor, Featured collection, and Outbox', async () => {
		const wfRes = await federation.fetch(
			new Request(
				'https://fediscrobble.snakepit.us/.well-known/webfinger?resource=acct:apuser@fediscrobble.snakepit.us'
			),
			{ contextData: undefined }
		);
		expect(wfRes.status).toBe(200);

		const actorRes = await federation.fetch(
			new Request('https://fediscrobble.snakepit.us/users/apuser', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(actorRes.status).toBe(200);
		const actorJson = (await actorRes.json()) as {
			type: string;
			preferredUsername: string;
			featured: string;
			followers: string;
			outbox: string;
		};
		expect(actorJson.type).toBe('Person');
		expect(actorJson.preferredUsername).toBe('apuser');
		expect(actorJson.featured).toContain('/users/apuser/featured');
		expect(JSON.stringify(actorJson)).toContain('Peripheral Vision');

		const featRes = await federation.fetch(
			new Request('https://fediscrobble.snakepit.us/users/apuser/featured', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(featRes.status).toBe(200);
		const featText = await featRes.text();
		expect(featText).toContain('Peripheral Vision');

		const outboxRes = await federation.fetch(
			new Request('https://fediscrobble.snakepit.us/users/apuser/outbox', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(outboxRes.status).toBe(200);
	});

	it('builds Listen(Audio) with visibility scopes and parses incoming Listen cleanly', async () => {
		const listenedAt = new Date('2026-12-08T11:00:00Z');
		const pubListen = buildListenActivity('https://fediscrobble.snakepit.us', 'apuser', {
			scrobbleId: 'scrob-1',
			actorId,
			trackName: 'Holy Roller',
			artistName: 'Spiritbox',
			albumName: 'Eternal Blue',
			durationMs: 173_000,
			releaseMbid: '11111111-2222-3333-4444-555555555555',
			recordingMbid: null,
			visibility: 'public',
			listenedAt
		});

		expect(pubListen.toIds.map((u) => u.href)).toContain(PUBLIC_COLLECTION.href);

		const followersListen = buildListenActivity('https://fediscrobble.snakepit.us', 'apuser', {
			scrobbleId: 'scrob-2',
			actorId,
			trackName: 'Secret Demo',
			artistName: 'AFI',
			albumName: 'Sing the Sorrow',
			durationMs: 210_000,
			releaseMbid: null,
			recordingMbid: null,
			visibility: 'followers',
			listenedAt
		});

		expect(followersListen.toIds.map((u) => u.href)).not.toContain(PUBLIC_COLLECTION.href);
		expect(followersListen.ccIds.map((u) => u.href)).not.toContain(PUBLIC_COLLECTION.href);

		const audioObj = await pubListen.getObject();
		expect(audioObj).toBeInstanceOf(Audio);
		const parsed = parseIncomingListen(pubListen, audioObj as Audio);
		expect(parsed).toMatchObject({
			trackName: 'Holy Roller',
			artistName: 'Spiritbox',
			albumName: 'Eternal Blue',
			durationMs: 173_000,
			releaseMbid: '11111111-2222-3333-4444-555555555555'
		});
		expect(parsed.listenedAt.toISOString()).toBe('2026-12-08T11:00:00.000Z');
	});

	it('returns 404 for unknown WebFinger resource', async () => {
		const res = await federation.fetch(
			new Request(
				'https://fediscrobble.snakepit.us/.well-known/webfinger?resource=acct:nobody@fediscrobble.snakepit.us'
			),
			{ contextData: undefined }
		);
		expect(res.status).toBe(404);
	});

	it('fans out public listens to followers and enabled Music Relays, but keeps unlisted/followers off relays', async () => {
		await db
			.insert(relaySubscriptions)
			.values({
				relayUri: 'https://relay.music.example/actor',
				inboxUri: 'https://relay.music.example/inbox',
				enabled: true
			})
			.onConflictDoNothing();

		const sendActivity = vi.fn().mockResolvedValue(undefined);
		const spy = vi.spyOn(federation, 'createContext').mockReturnValue({
			sendActivity
		} as unknown as ReturnType<typeof federation.createContext>);

		try {
			await emitListenForScrobble({
				scrobbleId: 'fanout-public',
				actorId,
				trackName: 'Public Track',
				artistName: 'Relay Band',
				albumName: 'Broadcast',
				durationMs: 200_000,
				releaseMbid: null,
				recordingMbid: null,
				visibility: 'public',
				listenedAt: new Date()
			});

			// 1st call: followers, 2nd call: enabled relays
			expect(sendActivity).toHaveBeenCalledTimes(2);
			expect(sendActivity.mock.calls[0]?.[1]).toBe('followers');
			expect(Array.isArray(sendActivity.mock.calls[1]?.[1])).toBe(true);

			sendActivity.mockClear();

			await emitListenForScrobble({
				scrobbleId: 'fanout-unlisted',
				actorId,
				trackName: 'Unlisted Track',
				artistName: 'Relay Band',
				albumName: 'Broadcast',
				durationMs: 200_000,
				releaseMbid: null,
				recordingMbid: null,
				visibility: 'unlisted',
				listenedAt: new Date()
			});

			// Unlisted delivers to followers only — never to Music Relays
			expect(sendActivity).toHaveBeenCalledTimes(1);
			expect(sendActivity.mock.calls[0]?.[1]).toBe('followers');
		} finally {
			spy.mockRestore();
		}
	});

	it('blocks private/loopback URLs, non-admin relay mutations, and expired now-playing share-spin', async () => {
		expect(() => assertPublicHttpUrl('http://127.0.0.1/actor')).toThrow();
		expect(() => assertPublicHttpUrl('http://[::1]/actor')).toThrow();
		expect(() => assertPublicHttpUrl('http://10.0.0.5/actor')).toThrow();
		expect(() => assertPublicHttpUrl('https://relay.example/actor')).not.toThrow();

		const prevAdmins = process.env.ADMIN_USERNAMES;
		process.env.ADMIN_USERNAMES = 'superadmin';
		try {
			await expect(
				postRelay({
					locals: {
						user: {
							actor: { id: actorId, handle: '@apuser@fediscrobble.snakepit.us' } as NonNullable<
								App.Locals['user']
							>['actor'],
							account: { actorId, username: 'apuser' } as NonNullable<App.Locals['user']>['account']
						}
					},
					request: new Request('https://fediscrobble.snakepit.us/api/relays', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ relayUri: 'https://relay.example/actor' })
					})
				} as Parameters<typeof postRelay>[0])
			).rejects.toMatchObject({ status: 403 });
		} finally {
			if (prevAdmins === undefined) {
				delete process.env.ADMIN_USERNAMES;
			} else {
				process.env.ADMIN_USERNAMES = prevAdmins;
			}
		}

		// Expired nowPlaying should return 404 on Share Spin
		await db
			.insert(nowPlaying)
			.values({
				actorId,
				trackName: 'Old Track',
				artistName: 'Old Artist',
				albumName: '',
				expiresAt: new Date(Date.now() - 60_000)
			})
			.onConflictDoUpdate({
				target: nowPlaying.actorId,
				set: { expiresAt: new Date(Date.now() - 60_000) }
			});

		await expect(
			postShareSpin({
				locals: {
					user: {
						actor: { id: actorId } as NonNullable<App.Locals['user']>['actor'],
						account: {
							actorId,
							username: 'apuser',
							instanceDomain: 'dmv.community',
							accessToken: 'tok_ap'
						} as NonNullable<App.Locals['user']>['account']
					}
				},
				request: new Request('https://fediscrobble.snakepit.us/api/share-spin', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ useNowPlaying: true })
				})
			} as Parameters<typeof postShareSpin>[0])
		).rejects.toMatchObject({ status: 404 });
	});

	it('supports ActivityPub Move migration (outbound alsoKnownAs verification and inbound follower migration)', async () => {
		const savedAka = await setActorAlsoKnownAs(actorId, ['https://old.example/users/apuser']);
		expect(savedAka).toEqual(['https://old.example/users/apuser']);

		const actorRes = await federation.fetch(
			new Request('https://fediscrobble.snakepit.us/users/apuser', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(await actorRes.text()).toContain('https://old.example/users/apuser');

		// Outbound move requires target actor's alsoKnownAs to include our local actor URI
		const targetWithoutAka = new Person({
			id: new URL('https://new.example/users/apuser'),
			preferredUsername: 'apuser',
			inbox: new URL('https://new.example/users/apuser/inbox')
		});
		const targetWithAka = new Person({
			id: new URL('https://new.example/users/apuser'),
			preferredUsername: 'apuser',
			inbox: new URL('https://new.example/users/apuser/inbox'),
			aliases: [new URL('https://fediscrobble.snakepit.us/users/apuser')]
		});

		const lookupObject = vi
			.fn()
			.mockResolvedValueOnce(targetWithoutAka)
			.mockResolvedValueOnce(targetWithAka);
		const sendActivity = vi.fn().mockResolvedValue(undefined);
		const spy = vi.spyOn(federation, 'createContext').mockReturnValue({
			getActorUri: (u: string) => new URL(`https://fediscrobble.snakepit.us/users/${u}`),
			getFollowersUri: (u: string) =>
				new URL(`https://fediscrobble.snakepit.us/users/${u}/followers`),
			lookupObject,
			sendActivity
		} as unknown as ReturnType<typeof federation.createContext>);

		try {
			await expect(
				initiateAccountMove(actorId, 'apuser', 'https://new.example/users/apuser')
			).rejects.toThrow(/alsoKnownAs/);

			const moved = await initiateAccountMove(
				actorId,
				'apuser',
				'https://new.example/users/apuser'
			);
			expect(moved.movedToUri).toBe('https://new.example/users/apuser');
		} finally {
			spy.mockRestore();
		}

		// Inbound Move migrates local user's follow from oldRemote -> newRemote
		const [oldRemote] = await db
			.insert(actors)
			.values({
				uri: 'https://old-remote.example/users/dj',
				handle: '@dj@old-remote.example',
				displayName: 'Remote DJ',
				inboxUri: 'https://old-remote.example/users/dj/inbox',
				isLocal: false
			})
			.returning();

		await db.insert(apFollows).values({
			followerActorId: actorId,
			targetActorId: oldRemote.id,
			state: 'accepted'
		});

		const newRemotePerson = new Person({
			id: new URL('https://new-remote.example/users/dj'),
			preferredUsername: 'dj',
			name: 'Remote DJ New',
			inbox: new URL('https://new-remote.example/users/dj/inbox'),
			aliases: [new URL('https://old-remote.example/users/dj')]
		});

		const fakeCtx = {
			origin: 'https://fediscrobble.snakepit.us',
			getActorUri: (u: string) => new URL(`https://fediscrobble.snakepit.us/users/${u}`),
			lookupObject: vi.fn().mockResolvedValue(newRemotePerson),
			sendActivity: vi.fn().mockResolvedValue(undefined)
		} as unknown as Parameters<typeof handleIncomingMoveActivity>[0];

		// Forged Move (actor != object) is rejected
		const forged = new Move({
			actor: new URL('https://evil.example/users/attacker'),
			object: new URL('https://old-remote.example/users/dj'),
			target: new URL('https://new-remote.example/users/dj')
		});
		expect(await handleIncomingMoveActivity(fakeCtx, forged)).toBe(false);

		// Valid Move migrates follow to new-remote.example
		const validMove = new Move({
			actor: new URL('https://old-remote.example/users/dj'),
			object: new URL('https://old-remote.example/users/dj'),
			target: new URL('https://new-remote.example/users/dj')
		});
		expect(await handleIncomingMoveActivity(fakeCtx, validMove)).toBe(true);

		const [updatedOld] = await db.select().from(actors).where(eq(actors.id, oldRemote.id));
		expect(updatedOld.movedToUri).toBe('https://new-remote.example/users/dj');

		const migratedFollows = await db
			.select({ uri: actors.uri })
			.from(apFollows)
			.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
			.where(eq(apFollows.followerActorId, actorId));
		expect(migratedFollows.map((f) => f.uri)).toContain('https://new-remote.example/users/dj');
		expect(migratedFollows.map((f) => f.uri)).not.toContain('https://old-remote.example/users/dj');
	});
});
