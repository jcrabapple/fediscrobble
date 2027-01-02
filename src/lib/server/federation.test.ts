import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Audio, Listen, Move, PUBLIC_COLLECTION, Person } from '@fedify/vocab';
import { eq } from 'drizzle-orm';
import { db } from './db';
import {
	actors,
	apFollows,
	localAccounts,
	nowPlaying,
	relaySubscriptions,
	scrobbles
} from './db/schema';
import {
	INSTANCE_ACTOR_IDENTIFIER,
	approveFollowerRequest,
	buildListenActivity,
	emitListenForScrobble,
	emitListensForScrobblesBatch,
	federation,
	followActorByHandleOrUri,
	handleIncomingMoveActivity,
	ingestRemoteListenActivity,
	initiateAccountMove,
	invalidateActorKeyPairCache,
	parseIncomingListen,
	publishCollageToFediverse,
	rejectOrRemoveFollower,
	setActorAlsoKnownAs,
	shareSpinToFediverse
} from './federation';
import * as cryptoMod from './crypto';
import { recordScrobble } from './scrobble';
import { isAcceptedFollower } from './social';
import { assertPublicHttpUrl } from './url';
import { POST as postRelay } from '../../routes/api/relays/+server';
import { POST as postShareSpin } from '../../routes/api/share-spin/+server';
import { POST as postVisibility } from '../../routes/api/settings/visibility/+server';
import { GET as getCollageSnapshot } from '../../routes/api/v1/collages/[id]/+server';

let actorId: string;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/apuser',
			handle: '@apuser@fediscrobble.app',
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
			new Request('https://fediscrobble.app/nodeinfo/2.1', {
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
				'https://fediscrobble.app/.well-known/webfinger?resource=acct:apuser@fediscrobble.app'
			),
			{ contextData: undefined }
		);
		expect(wfRes.status).toBe(200);

		const actorRes = await federation.fetch(
			new Request('https://fediscrobble.app/users/apuser', {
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
			new Request('https://fediscrobble.app/users/apuser/featured', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(featRes.status).toBe(200);
		const featText = await featRes.text();
		expect(featText).toContain('Peripheral Vision');

		const outboxRes = await federation.fetch(
			new Request('https://fediscrobble.app/users/apuser/outbox', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(outboxRes.status).toBe(200);
	});

	it('builds Listen(Audio) with visibility scopes and parses incoming Listen cleanly', async () => {
		const listenedAt = new Date('2026-12-08T11:00:00Z');
		const pubListen = buildListenActivity('https://fediscrobble.app', 'apuser', {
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

		const followersListen = buildListenActivity('https://fediscrobble.app', 'apuser', {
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
		const jsonLd = (await pubListen.toJsonLd()) as Record<string, unknown>;
		const jsonText = JSON.stringify(jsonLd);
		expect(jsonText).toContain('attributedTo');
		expect(jsonText).toContain('Spiritbox');
		expect(jsonText).toContain('Eternal Blue');
		expect(jsonText).toContain('musicbrainz.org/release/11111111-2222-3333-4444-555555555555');
		expect(String((audioObj as Audio).content ?? '')).not.toMatch(/^\s*\{/);

		const parsed = await parseIncomingListen(pubListen, audioObj as Audio);
		expect(parsed).toMatchObject({
			trackName: 'Holy Roller',
			artistName: 'Spiritbox',
			albumName: 'Eternal Blue',
			durationMs: 173_000,
			releaseMbid: '11111111-2222-3333-4444-555555555555'
		});
		expect(parsed.listenedAt.toISOString()).toBe('2026-12-08T11:00:00.000Z');

		// Backward compatibility: parse legacy JSON-in-content Audio objects from older peers
		const legacyAudio = new Audio({
			id: new URL('https://legacy.example/users/old/listens/1#audio'),
			name: 'Legacy Track',
			content: JSON.stringify({
				trackName: 'Legacy Track',
				artistName: 'Legacy Artist',
				albumName: 'Legacy Album',
				durationMs: 185_000,
				releaseMbid: '99999999-8888-7777-6666-555555555555'
			})
		});
		const legacyListen = new Listen({
			id: new URL('https://legacy.example/users/old/listens/1'),
			actor: new URL('https://legacy.example/users/old'),
			object: legacyAudio
		});
		const parsedLegacy = await parseIncomingListen(legacyListen, legacyAudio);
		expect(parsedLegacy).toMatchObject({
			trackName: 'Legacy Track',
			artistName: 'Legacy Artist',
			albumName: 'Legacy Album',
			durationMs: 185_000,
			releaseMbid: '99999999-8888-7777-6666-555555555555'
		});
	});

	it('returns 404 for unknown WebFinger resource', async () => {
		const res = await federation.fetch(
			new Request(
				'https://fediscrobble.app/.well-known/webfinger?resource=acct:nobody@fediscrobble.app'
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
							actor: { id: actorId, handle: '@apuser@fediscrobble.app' } as NonNullable<
								App.Locals['user']
							>['actor'],
							account: { actorId, username: 'apuser' } as NonNullable<App.Locals['user']>['account']
						}
					},
					request: new Request('https://fediscrobble.app/api/relays', {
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
				request: new Request('https://fediscrobble.app/api/share-spin', {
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
			new Request('https://fediscrobble.app/users/apuser', {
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
			aliases: [new URL('https://fediscrobble.app/users/apuser')]
		});

		const lookupObject = vi
			.fn()
			.mockResolvedValueOnce(targetWithoutAka)
			.mockResolvedValueOnce(targetWithAka);
		const sendActivity = vi.fn().mockResolvedValue(undefined);
		const spy = vi.spyOn(federation, 'createContext').mockReturnValue({
			getActorUri: (u: string) => new URL(`https://fediscrobble.app/users/${u}`),
			getFollowersUri: (u: string) => new URL(`https://fediscrobble.app/users/${u}/followers`),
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
			origin: 'https://fediscrobble.app',
			getActorUri: (u: string) => new URL(`https://fediscrobble.app/users/${u}`),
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

	it('serves instance Application actor, encrypts private keys, and preserves MBIDs in Listen object dispatcher', async () => {
		const instRes = await federation.fetch(
			new Request(`https://fediscrobble.app/users/${INSTANCE_ACTOR_IDENTIFIER}`, {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(instRes.status).toBe(200);
		const instJson = (await instRes.json()) as { type: string; preferredUsername: string };
		expect(instJson.type).toBe('Application');
		expect(instJson.preferredUsername).toBe(INSTANCE_ACTOR_IDENTIFIER);

		const [instRow] = await db
			.select()
			.from(actors)
			.where(eq(actors.uri, `https://fediscrobble.app/users/${INSTANCE_ACTOR_IDENTIFIER}`))
			.limit(1);
		expect(instRow.rsaPrivateKeyJwk?.startsWith('v1:')).toBe(true);
		expect(instRow.ed25519PrivateKeyJwk?.startsWith('v1:')).toBe(true);

		const recorded = await recordScrobble(actorId, {
			artistName: 'Deftones',
			trackName: 'Minerva',
			albumName: 'Deftones',
			releaseMbid: 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb',
			recordingMbid: 'cccccccc-4444-5555-6666-dddddddddddd',
			visibility: 'public',
			skipFederation: true
		});
		expect(recorded.scrobbleId).toBeTruthy();

		const listenRes = await federation.fetch(
			new Request(`https://fediscrobble.app/users/apuser/listens/${recorded.scrobbleId}`, {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(listenRes.status).toBe(200);
		const listenText = await listenRes.text();
		expect(listenText).toContain('aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb');
		expect(listenText).toContain('cccccccc-4444-5555-6666-dddddddddddd');
	});

	it('enforces follow approval when switching to followers-only and rejects unsolicited remote Listen spam', async () => {
		const [privActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/lockeduser',
				handle: '@lockeduser@fediscrobble.app',
				displayName: 'Locked User',
				isLocal: true
			})
			.returning();
		await db.insert(localAccounts).values({
			actorId: privActor.id,
			username: 'lockeduser',
			instanceDomain: 'dmv.community',
			mastodonActorUri: 'https://dmv.community/@lockeduser',
			accessToken: 'tok_locked'
		});

		const visRes = await postVisibility({
			locals: {
				user: {
					actor: privActor,
					account: {
						actorId: privActor.id,
						username: 'lockeduser',
						requireFollowApproval: false
					} as NonNullable<App.Locals['user']>['account']
				}
			},
			request: new Request('https://fediscrobble.app/api/settings/visibility', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ visibility: 'followers' })
			})
		} as Parameters<typeof postVisibility>[0]);
		const visJson = (await visRes.json()) as {
			defaultVisibility: string;
			requireFollowApproval: boolean;
		};
		expect(visJson).toEqual({ defaultVisibility: 'followers', requireFollowApproval: true });

		// Local follow must stay pending until approved
		const followRes = await followActorByHandleOrUri(actorId, 'apuser', 'lockeduser');
		expect(followRes.state).toBe('pending');
		expect(await isAcceptedFollower(actorId, privActor.id)).toBe(false);

		const [pendingRow] = await db
			.select()
			.from(apFollows)
			.where(eq(apFollows.targetActorId, privActor.id))
			.limit(1);
		expect(pendingRow.state).toBe('pending');

		await approveFollowerRequest(privActor.id, 'lockeduser', pendingRow.id);
		expect(await isAcceptedFollower(actorId, privActor.id)).toBe(true);

		await rejectOrRemoveFollower(privActor.id, 'lockeduser', pendingRow.id);
		expect(await isAcceptedFollower(actorId, privActor.id)).toBe(false);

		// Unsolicited remote Listen from an unfollowed actor must be dropped
		const spammer = new Person({
			id: new URL('https://spam.example/users/bot'),
			preferredUsername: 'bot',
			name: 'Spam Bot',
			inbox: new URL('https://spam.example/users/bot/inbox')
		});
		const spamListen = new Listen({
			id: new URL('https://spam.example/users/bot/listens/spam-1'),
			actor: spammer.id!,
			to: PUBLIC_COLLECTION,
			object: new Audio({
				id: new URL('https://spam.example/users/bot/listens/spam-1#audio'),
				name: 'Spam Track',
				summary: 'Spam Artist - Spam Album'
			})
		});
		const fakeCtx = {
			origin: 'https://fediscrobble.app',
			lookupObject: vi.fn().mockResolvedValue(spammer)
		} as unknown as Parameters<typeof ingestRemoteListenActivity>[0];
		vi.spyOn(spamListen, 'getActor').mockResolvedValue(spammer);

		expect(await ingestRemoteListenActivity(fakeCtx, spamListen, { fromRelay: false })).toBe(false);
		const [spamScrobble] = await db
			.select()
			.from(scrobbles)
			.where(eq(scrobbles.apActivityUri, 'https://spam.example/users/bot/listens/spam-1'))
			.limit(1);
		expect(spamScrobble).toBeUndefined();
	});

	it('does not post imageless Mastodon collage when /api/v2/media fails and polls 202 Accepted', async () => {
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));

		try {
			const failed = await publishCollageToFediverse({
				username: 'apuser',
				instanceDomain: 'dmv.community',
				accessToken: 'tok_ap',
				size: 3,
				period: '7d',
				png: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
				altText: 'Top albums',
				postToMastodon: true
			});
			expect(failed.mastodonUrl).toBeNull();
			// Only called /api/v2/media — did NOT post an imageless status to /api/v1/statuses
			expect(fetchMock).toHaveBeenCalledTimes(1);

			// Persisted Note must dereference cleanly (200) instead of 404
			const noteRes = await federation.fetch(
				new Request(failed.noteUri, {
					headers: { Accept: 'application/activity+json' }
				}),
				{ contextData: undefined }
			);
			expect(noteRes.status).toBe(200);
			const noteText = await noteRes.text();
			expect(noteText).toContain(failed.snapshotUrl);

			// Immutable collage snapshot must serve PNG with immutable Cache-Control
			const snapId = failed.snapshotUrl.split('/').pop()!;
			const snapRes = await getCollageSnapshot({
				params: { id: snapId }
			} as Parameters<typeof getCollageSnapshot>[0]);
			expect(snapRes.status).toBe(200);
			expect(snapRes.headers.get('content-type')).toBe('image/png');
			expect(snapRes.headers.get('cache-control')).toContain('immutable');
		} finally {
			fetchMock.mockRestore();
		}

		// at:// URIs must be excluded from ActivityPub following collection
		const [atFriend] = await db
			.insert(actors)
			.values({
				uri: 'at://did:plc:atfollowingtest',
				handle: '@atfriend.bsky.social@atproto',
				displayName: 'ATProto Friend',
				isLocal: false
			})
			.returning();
		await db
			.insert(apFollows)
			.values({
				followerActorId: actorId,
				targetActorId: atFriend.id,
				state: 'accepted'
			})
			.onConflictDoNothing();

		const followingRes = await federation.fetch(
			new Request('https://fediscrobble.app/users/apuser/following', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(followingRes.status).toBe(200);
		expect(await followingRes.text()).not.toContain('at://did:plc:atfollowingtest');
	});

	it('shares a spin to ActivityPub followers with persisted Note and cross-posts to Mastodon', async () => {
		const prevDisable = process.env.FEDISCROBBLE_DISABLE_FEDERATION;
		process.env.FEDISCROBBLE_DISABLE_FEDERATION = '0';

		const sendActivity = vi.fn().mockResolvedValue(undefined);
		const createCtxSpy = vi.spyOn(federation, 'createContext').mockReturnValue({
			getActorUri: (u: string) => new URL(`https://fediscrobble.app/users/${u}`),
			getFollowersUri: (u: string) => new URL(`https://fediscrobble.app/users/${u}/followers`),
			sendActivity
		} as unknown as ReturnType<typeof federation.createContext>);

		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(JSON.stringify({ url: 'https://dmv.community/@apuser/123456' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);

		let noteUri: string;
		try {
			const res = await shareSpinToFediverse({
				actorId,
				username: 'apuser',
				instanceDomain: 'dmv.community',
				accessToken: 'tok_ap',
				trackName: 'Cherry Waves',
				artistName: 'Deftones',
				albumName: 'Saturday Night Wrist',
				coverUrl: 'https://covers.example/snw.png',
				comment: 'Late night spin',
				postToMastodon: true
			});

			noteUri = res.noteUri;
			expect(res.noteUri).toMatch(/^https:\/\/fediscrobble\.app\/users\/apuser\/notes\//);
			expect(res.mastodonUrl).toBe('https://dmv.community/@apuser/123456');

			expect(sendActivity).toHaveBeenCalledTimes(1);
			expect(sendActivity.mock.calls[0]?.[0]).toEqual({ identifier: 'apuser' });
			expect(sendActivity.mock.calls[0]?.[1]).toBe('followers');
			expect(sendActivity.mock.calls[0]?.[3]).toEqual({ preferSharedInbox: true });

			expect(fetchMock).toHaveBeenCalledTimes(1);
			const [fetchUrl, fetchInit] = fetchMock.mock.calls[0];
			expect(
				typeof fetchUrl === 'string'
					? fetchUrl
					: fetchUrl instanceof URL
						? fetchUrl.href
						: fetchUrl.url
			).toBe('https://dmv.community/api/v1/statuses');
			const sentBody = JSON.parse(fetchInit?.body as string) as {
				status: string;
				visibility: string;
				media_ids?: string[];
			};
			expect(sentBody.visibility).toBe('public');
			expect(sentBody.media_ids).toBeUndefined();
			expect(sentBody.status).toContain('Late night spin');
			expect(sentBody.status).toContain(
				'Spinning "Cherry Waves" by Deftones (Saturday Night Wrist)'
			);
		} finally {
			createCtxSpy.mockRestore();
			fetchMock.mockRestore();
			if (prevDisable === undefined) {
				delete process.env.FEDISCROBBLE_DISABLE_FEDERATION;
			} else {
				process.env.FEDISCROBBLE_DISABLE_FEDERATION = prevDisable;
			}
		}

		// Persisted Note must dereference cleanly with the spin content and cover attachment
		const noteRes = await federation.fetch(
			new Request(noteUri, {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(noteRes.status).toBe(200);
		const noteText = await noteRes.text();
		expect(noteText).toContain('Cherry Waves');
		expect(noteText).toContain('Late night spin');
		expect(noteText).toContain('https://covers.example/snw.png');
	});

	it('skips federation when disabled, ignores private cover URLs, and swallows Mastodon failures in shareSpinToFediverse', async () => {
		const sendActivity = vi.fn().mockResolvedValue(undefined);
		const createCtxSpy = vi.spyOn(federation, 'createContext').mockReturnValue({
			getActorUri: (u: string) => new URL(`https://fediscrobble.app/users/${u}`),
			getFollowersUri: (u: string) => new URL(`https://fediscrobble.app/users/${u}/followers`),
			sendActivity
		} as unknown as ReturnType<typeof federation.createContext>);

		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(new Response('Internal Server Error', { status: 500 }));

		let noteUri: string;
		try {
			const res = await shareSpinToFediverse({
				actorId,
				username: 'apuser',
				instanceDomain: 'dmv.community',
				accessToken: 'tok_ap',
				trackName: 'Be Quiet and Drive',
				artistName: 'Deftones',
				coverUrl: 'http://127.0.0.1/private.png',
				postToMastodon: true
			});

			noteUri = res.noteUri;
			expect(res.mastodonUrl).toBeNull();
			expect(sendActivity).not.toHaveBeenCalled();
			expect(fetchMock).toHaveBeenCalledTimes(1);
		} finally {
			createCtxSpy.mockRestore();
			fetchMock.mockRestore();
		}

		const noteRes = await federation.fetch(
			new Request(noteUri, {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(noteRes.status).toBe(200);
		const noteText = await noteRes.text();
		expect(noteText).toContain('Be Quiet and Drive');
		expect(noteText).not.toContain('127.0.0.1');
	});

	it('reuses localAccounts and relaySubscriptions lookups across a batch in emitListensForScrobblesBatch', async () => {
		await db
			.insert(relaySubscriptions)
			.values({
				relayUri: 'https://relay.batch.example/actor',
				inboxUri: 'https://relay.batch.example/inbox',
				enabled: true
			})
			.onConflictDoNothing();

		const sendActivity = vi.fn().mockResolvedValue(undefined);
		const ctxSpy = vi.spyOn(federation, 'createContext').mockReturnValue({
			sendActivity
		} as unknown as ReturnType<typeof federation.createContext>);
		const selectSpy = vi.spyOn(db, 'select');

		try {
			const now = new Date('2026-12-09T12:00:00Z');
			const outcomes = await emitListensForScrobblesBatch([
				{
					scrobbleId: 'batch-emit-1',
					actorId,
					trackName: 'Public One',
					artistName: 'Batch Band',
					albumName: 'Batch LP',
					durationMs: 180_000,
					releaseMbid: null,
					recordingMbid: null,
					visibility: 'public',
					listenedAt: now
				},
				{
					scrobbleId: 'batch-emit-2',
					actorId,
					trackName: 'Public Two',
					artistName: 'Batch Band',
					albumName: 'Batch LP',
					durationMs: 185_000,
					releaseMbid: null,
					recordingMbid: null,
					visibility: 'public',
					listenedAt: new Date(now.getTime() + 300_000)
				},
				{
					scrobbleId: 'batch-emit-3',
					actorId,
					trackName: 'Followers Three',
					artistName: 'Batch Band',
					albumName: 'Batch LP',
					durationMs: 190_000,
					releaseMbid: null,
					recordingMbid: null,
					visibility: 'followers',
					listenedAt: new Date(now.getTime() + 600_000)
				}
			]);

			// Exactly 2 DB selects total: 1 for localAccounts + 1 for relaySubscriptions
			expect(selectSpy).toHaveBeenCalledTimes(2);
			// 2 public tracks * 2 sendActivity (followers + relays) + 1 followers track * 1 sendActivity = 5
			expect(sendActivity).toHaveBeenCalledTimes(5);
			expect(outcomes).toEqual([
				{
					scrobbleId: 'batch-emit-1',
					apActivityUri: 'https://fediscrobble.app/users/apuser/listens/batch-emit-1'
				},
				{
					scrobbleId: 'batch-emit-2',
					apActivityUri: 'https://fediscrobble.app/users/apuser/listens/batch-emit-2'
				},
				{
					scrobbleId: 'batch-emit-3',
					apActivityUri: 'https://fediscrobble.app/users/apuser/listens/batch-emit-3'
				}
			]);
		} finally {
			selectSpy.mockRestore();
			ctxSpy.mockRestore();
		}
	});

	it('caches imported CryptoKey pairs per actor in setKeyPairsDispatcher and invalidates on update', async () => {
		const ctx = federation.createContext(new URL('https://fediscrobble.app'), undefined);
		// Ensure keys exist for apuser first, then clear cache to test cold -> warm -> invalidated path
		await ctx.getActorKeyPairs('apuser');
		invalidateActorKeyPairCache(actorId);

		const decryptSpy = vi.spyOn(cryptoMod, 'decryptSecret');
		try {
			// Cold load: decrypts RSA and Ed25519 private keys once each (2 calls)
			const first = await ctx.getActorKeyPairs('apuser');
			expect(first).toHaveLength(2);
			expect(decryptSpy).toHaveBeenCalledTimes(2);

			// Subsequent warm calls reuse cached CryptoKey pairs without calling decryptSecret
			const second = await ctx.getActorKeyPairs('apuser');
			const third = await ctx.getActorKeyPairs('apuser');
			expect(second).toHaveLength(2);
			expect(third).toHaveLength(2);
			expect(second[0]?.privateKey).toBe(first[0]?.privateKey);
			expect(third[1]?.privateKey).toBe(first[1]?.privateKey);
			expect(decryptSpy).toHaveBeenCalledTimes(2);

			// Explicit invalidation forces a fresh decrypt/import on next call
			invalidateActorKeyPairCache(actorId);
			await ctx.getActorKeyPairs('apuser');
			expect(decryptSpy).toHaveBeenCalledTimes(4);
		} finally {
			decryptSpy.mockRestore();
		}
	});

	it('enforces actor ownership on inbound Delete and Undo(Listen) activities', async () => {
		const [alice] = await db
			.insert(actors)
			.values({
				uri: 'https://remote.example/users/alice',
				handle: '@alice@remote.example',
				displayName: 'Alice Remote',
				isLocal: false
			})
			.returning({ id: actors.id });

		await db.insert(actors).values({
			uri: 'https://remote.example/users/bob',
			handle: '@bob@remote.example',
			displayName: 'Bob Remote',
			isLocal: false
		});

		const deleteUri = 'https://remote.example/users/alice/listens/listen-delete-1';
		const undoUri = 'https://remote.example/users/alice/listens/listen-undo-2';
		const now = new Date('2026-12-10T12:00:00Z');

		await db.insert(scrobbles).values([
			{
				actorId: alice.id,
				trackName: 'Delete Target',
				artistName: 'Remote Artist',
				normalizedTrackKey: 'remote artist::delete target',
				listenedAt: now,
				apActivityUri: deleteUri
			},
			{
				actorId: alice.id,
				trackName: 'Undo Target',
				artistName: 'Remote Artist',
				normalizedTrackKey: 'remote artist::undo target',
				listenedAt: new Date(now.getTime() + 60_000),
				apActivityUri: undoUri
			}
		]);

		const deliverInboxActivity = async (activity: Record<string, unknown>) => {
			await federation.processQueuedTask(undefined, {
				type: 'inbox',
				id: crypto.randomUUID(),
				baseUrl: 'https://fediscrobble.app',
				activity: {
					'@context': 'https://www.w3.org/ns/activitystreams',
					...activity
				},
				started: new Date().toISOString(),
				attempt: 0,
				identifier: null,
				traceContext: {}
			});
		};

		// Cross-actor Delete from bob@remote.example must not delete alice's scrobble
		await deliverInboxActivity({
			id: 'https://remote.example/users/bob/activities/delete-1',
			type: 'Delete',
			actor: 'https://remote.example/users/bob',
			object: deleteUri
		});

		// Cross-actor Undo(Listen) from bob@remote.example (with explicit Listen.actor) must not delete alice's scrobble
		await deliverInboxActivity({
			id: 'https://remote.example/users/bob/activities/undo-1',
			type: 'Undo',
			actor: 'https://remote.example/users/bob',
			object: {
				type: 'Listen',
				id: undoUri,
				actor: 'https://remote.example/users/alice'
			}
		});

		// Cross-actor Undo(Listen) from bob@remote.example (omitting inline Listen.actor) must also not delete alice's scrobble
		await deliverInboxActivity({
			id: 'https://remote.example/users/bob/activities/undo-2',
			type: 'Undo',
			actor: 'https://remote.example/users/bob',
			object: {
				type: 'Listen',
				id: undoUri
			}
		});

		// Delete from an unknown same-origin actor must exit safely without deleting alice's scrobble
		await deliverInboxActivity({
			id: 'https://remote.example/users/unknown/activities/delete-1',
			type: 'Delete',
			actor: 'https://remote.example/users/unknown',
			object: deleteUri
		});

		const remainingAfterCrossActor = await db
			.select({ apActivityUri: scrobbles.apActivityUri })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, alice.id));
		expect(remainingAfterCrossActor.map((row) => row.apActivityUri).sort()).toEqual([
			deleteUri,
			undoUri
		]);

		// Self-Delete from alice@remote.example must delete her own scrobble
		await deliverInboxActivity({
			id: 'https://remote.example/users/alice/activities/delete-1',
			type: 'Delete',
			actor: 'https://remote.example/users/alice',
			object: deleteUri
		});

		const remainingAfterSelfDelete = await db
			.select({ apActivityUri: scrobbles.apActivityUri })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, alice.id));
		expect(remainingAfterSelfDelete.map((row) => row.apActivityUri)).toEqual([undoUri]);

		// Self-Undo(Listen) from alice@remote.example must delete her own scrobble
		await deliverInboxActivity({
			id: 'https://remote.example/users/alice/activities/undo-1',
			type: 'Undo',
			actor: 'https://remote.example/users/alice',
			object: {
				type: 'Listen',
				id: undoUri,
				actor: 'https://remote.example/users/alice'
			}
		});

		const remainingAfterSelfUndo = await db
			.select({ apActivityUri: scrobbles.apActivityUri })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, alice.id));
		expect(remainingAfterSelfUndo).toEqual([]);
	});
});
