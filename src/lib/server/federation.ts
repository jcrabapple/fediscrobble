/// <reference lib="esnext.temporal" />
import { Temporal as TemporalPolyfill } from '@js-temporal/polyfill';
import {
	createFederation,
	exportJwk,
	generateCryptoKeyPair,
	importJwk,
	type Context
} from '@fedify/fedify';
import {
	Accept,
	Announce,
	Audio,
	Create,
	Endpoints,
	Follow,
	Image,
	Listen,
	Move,
	Note,
	PUBLIC_COLLECTION,
	Person,
	PropertyValue,
	Undo,
	isActor,
	type Actor,
	type Recipient
} from '@fedify/vocab';
import { SqliteKvStore, SqliteMessageQueue } from '@fedify/sqlite';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { decryptSecret } from './crypto';
import { db, fedifySqlite } from './db';
import {
	actors,
	apFollows,
	localAccounts,
	relaySubscriptions,
	releases,
	scrobbles
} from './db/schema';
import {
	recordScrobble,
	registerScrobbleFederationHook,
	updateNowPlaying,
	type FederatedScrobblePayload
} from './scrobble';
import { assertPublicHttpUrl, isPrivateHost } from './url';

if (typeof (globalThis as { Temporal?: unknown }).Temporal === 'undefined') {
	(globalThis as { Temporal?: unknown }).Temporal = TemporalPolyfill;
}

export interface FeaturedPin {
	type: 'album' | 'track' | 'artist';
	title: string;
	subtitle?: string;
	url?: string;
}

export function getPublicOrigin(fallbackOrigin?: string): string {
	return (process.env.PUBLIC_ORIGIN || fallbackOrigin || 'https://fediscrobble.app').replace(
		/\/+$/,
		''
	);
}

export const federation = createFederation<void>({
	kv: new SqliteKvStore(fedifySqlite),
	queue: new SqliteMessageQueue(fedifySqlite),
	...(process.env.PUBLIC_ORIGIN ? { origin: getPublicOrigin() } : {})
});

async function findLocalUserByUsername(username: string) {
	const [row] = await db
		.select({ actor: actors, account: localAccounts })
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(localAccounts.username, username))
		.limit(1);
	return row ?? null;
}

async function upsertRemoteActor(remote: Actor): Promise<typeof actors.$inferSelect | null> {
	if (!remote.id) return null;
	const uri = remote.id.href;
	const host = remote.id.host;
	const pref = remote.preferredUsername?.toString() || 'listener';
	const handle = `@${pref}@${host}`;
	const displayName = remote.name?.toString() || pref;
	const summary = remote.summary?.toString() || '';
	const inboxUri = remote.inboxId?.href ?? null;
	const sharedInboxUri = remote.endpoints?.sharedInbox?.href ?? null;

	let avatarUrl: string | null = null;
	const icon = await remote.getIcon();
	if (icon?.url instanceof URL) {
		avatarUrl = icon.url.href;
	}

	const [existing] = await db.select().from(actors).where(eq(actors.uri, uri)).limit(1);
	if (existing) {
		if (existing.isLocal) return existing;
		const [updated] = await db
			.update(actors)
			.set({
				handle,
				displayName,
				summary,
				avatarUrl: avatarUrl ?? existing.avatarUrl,
				inboxUri: inboxUri ?? existing.inboxUri,
				sharedInboxUri: sharedInboxUri ?? existing.sharedInboxUri,
				updatedAt: new Date()
			})
			.where(eq(actors.id, existing.id))
			.returning();
		return updated;
	}

	const [inserted] = await db
		.insert(actors)
		.values({
			uri,
			handle,
			displayName,
			summary,
			avatarUrl,
			isLocal: false,
			inboxUri,
			sharedInboxUri
		})
		.returning();
	return inserted;
}

export function buildListenActivity(
	origin: string,
	username: string,
	payload: FederatedScrobblePayload
): Listen {
	const actorUri = new URL(`/users/${encodeURIComponent(username)}`, origin);
	const followersUri = new URL(`/users/${encodeURIComponent(username)}/followers`, origin);
	const listenUri = new URL(
		`/users/${encodeURIComponent(username)}/listens/${encodeURIComponent(payload.scrobbleId)}`,
		origin
	);
	const audioUri = new URL(`${listenUri.href}#audio`);
	const published = Temporal.Instant.fromEpochMilliseconds(payload.listenedAt.getTime());

	const mbUrl = payload.recordingMbid
		? new URL(`https://musicbrainz.org/recording/${encodeURIComponent(payload.recordingMbid)}`)
		: payload.releaseMbid
			? new URL(`https://musicbrainz.org/release/${encodeURIComponent(payload.releaseMbid)}`)
			: new URL(`/users/${encodeURIComponent(username)}`, origin);

	const summaryText = payload.albumName
		? `${payload.artistName} - ${payload.albumName}`
		: payload.artistName;

	const structuredContent = JSON.stringify({
		trackName: payload.trackName,
		artistName: payload.artistName,
		albumName: payload.albumName || undefined,
		durationMs: payload.durationMs || undefined,
		releaseMbid: payload.releaseMbid || undefined,
		recordingMbid: payload.recordingMbid || undefined
	});

	const to = payload.visibility === 'public' ? PUBLIC_COLLECTION : followersUri;
	const ccs =
		payload.visibility === 'public'
			? [followersUri]
			: payload.visibility === 'unlisted'
				? [PUBLIC_COLLECTION]
				: [];

	const audio = new Audio({
		id: audioUri,
		name: payload.trackName,
		summary: summaryText,
		content: structuredContent,
		duration:
			payload.durationMs && payload.durationMs > 0
				? Temporal.Duration.from({ milliseconds: payload.durationMs })
				: undefined,
		url: mbUrl,
		published,
		to,
		ccs
	});

	return new Listen({
		id: listenUri,
		actor: actorUri,
		object: audio,
		published,
		to,
		ccs
	});
}

export function parseIncomingListen(listen: Listen, audio: Audio) {
	const rawName = audio.name?.toString()?.trim() || '';
	let trackName = rawName;
	let artistName = '';
	let albumName = '';
	let durationMs: number | null = null;
	let releaseMbid: string | null = null;
	let recordingMbid: string | null = null;

	const contentStr = audio.content?.toString()?.trim();
	if (contentStr && contentStr.startsWith('{')) {
		try {
			const parsed = JSON.parse(contentStr) as {
				trackName?: string;
				artistName?: string;
				albumName?: string;
				durationMs?: number;
				releaseMbid?: string;
				recordingMbid?: string;
			};
			if (parsed.trackName) trackName = parsed.trackName.trim();
			if (parsed.artistName) artistName = parsed.artistName.trim();
			if (parsed.albumName) albumName = parsed.albumName.trim();
			if (typeof parsed.durationMs === 'number') durationMs = parsed.durationMs;
			if (parsed.releaseMbid) releaseMbid = parsed.releaseMbid;
			if (parsed.recordingMbid) recordingMbid = parsed.recordingMbid;
		} catch {
			// Fall back to summary parsing
		}
	}

	if (!artistName) {
		const summary = audio.summary?.toString()?.trim() || '';
		if (summary.includes(' - ')) {
			const [art, ...rest] = summary.split(' - ');
			artistName = art.trim();
			albumName = albumName || rest.join(' - ').trim();
		} else if (summary) {
			artistName = summary;
		}
	}

	if (!durationMs && audio.duration) {
		try {
			durationMs = audio.duration.total({ unit: 'milliseconds' });
		} catch {
			durationMs = null;
		}
	}

	const instant = listen.published ?? audio.published;
	const listenedAt = instant ? new Date(instant.epochMilliseconds) : new Date();

	return {
		trackName,
		artistName,
		albumName,
		durationMs,
		releaseMbid,
		recordingMbid,
		listenedAt
	};
}

async function ingestRemoteListenActivity(ctx: Context<void>, listen: Listen) {
	const remoteActor = await listen.getActor(ctx);
	if (!remoteActor || !isActor(remoteActor) || !remoteActor.id) return;

	// Verify Listen activity origin matches the claimed actor's origin when an ID is provided
	if (listen.id && listen.id.origin !== remoteActor.id.origin) {
		return;
	}

	const obj = await listen.getObject(ctx);
	if (!(obj instanceof Audio)) return;

	const storedActor = await upsertRemoteActor(remoteActor);
	if (!storedActor || storedActor.isLocal) return;

	const parsed = parseIncomingListen(listen, obj);
	if (!parsed.trackName || !parsed.artistName) return;

	// Clamp future-dated timestamps (> 10 minutes ahead) to prevent leaderboard pinning
	const nowMs = Date.now();
	if (parsed.listenedAt.getTime() > nowMs + 10 * 60 * 1000) {
		parsed.listenedAt = new Date(nowMs);
	}

	const toIds = [...listen.toIds.map((u) => u.href), ...listen.ccIds.map((u) => u.href)];
	const isPublic = toIds.includes(PUBLIC_COLLECTION.href);
	const isDirectPublic = listen.toIds.some((u) => u.href === PUBLIC_COLLECTION.href);
	const visibility = isDirectPublic ? 'public' : isPublic ? 'unlisted' : 'followers';

	await recordScrobble(storedActor.id, {
		...parsed,
		visibility,
		source: 'activitypub',
		apActivityUri: listen.id?.href ?? null,
		skipFederation: true
	});

	if (Math.abs(nowMs - parsed.listenedAt.getTime()) < 5 * 60 * 1000) {
		await updateNowPlaying(storedActor.id, { ...parsed, visibility });
	}
}

export async function handleIncomingMoveActivity(ctx: Context<void>, move: Move): Promise<boolean> {
	if (!move.actorId || !move.objectId || !move.targetId) return false;
	// Anti-spoofing: the moving actor must be the object being moved, and cannot move to itself
	if (move.actorId.href !== move.objectId.href) return false;
	if (move.objectId.href === move.targetId.href) return false;

	// SSRF guard before fetching remote target actor
	try {
		assertPublicHttpUrl(move.targetId.href, 'move target URI');
	} catch {
		return false;
	}

	const [oldActor] = await db
		.select()
		.from(actors)
		.where(eq(actors.uri, move.objectId.href))
		.limit(1);
	if (!oldActor || oldActor.isLocal) return false;

	const targetObj = await ctx.lookupObject(move.targetId);
	if (!targetObj || !isActor(targetObj) || !targetObj.id) return false;

	// Per Mastodon/ActivityPub Move spec, target must list oldActor in alsoKnownAs (aliases)
	const targetAkaIds = targetObj.aliasIds.map((u: URL) => u.href);
	if (!targetAkaIds.includes(move.objectId.href)) {
		return false;
	}

	const newActor = await upsertRemoteActor(targetObj);
	if (!newActor) return false;

	await db
		.update(actors)
		.set({ movedToUri: targetObj.id.href, updatedAt: new Date() })
		.where(eq(actors.id, oldActor.id));

	// Migrate all local users who followed oldActor to follow newActor
	const localFollowers = await db
		.select({
			followId: apFollows.id,
			followerActorId: apFollows.followerActorId,
			username: localAccounts.username
		})
		.from(apFollows)
		.innerJoin(localAccounts, eq(apFollows.followerActorId, localAccounts.actorId))
		.where(eq(apFollows.targetActorId, oldActor.id));

	for (const follower of localFollowers) {
		await db.delete(apFollows).where(eq(apFollows.id, follower.followId));
		if (follower.followerActorId === newActor.id) continue;

		await db
			.insert(apFollows)
			.values({
				followerActorId: follower.followerActorId,
				targetActorId: newActor.id,
				state: newActor.isLocal ? 'accepted' : 'pending'
			})
			.onConflictDoNothing();

		if (!newActor.isLocal && process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
			try {
				const followActivity = new Follow({
					id: new URL(
						`/users/${encodeURIComponent(follower.username)}/follows/${crypto.randomUUID()}`,
						ctx.origin
					),
					actor: ctx.getActorUri(follower.username),
					object: targetObj.id,
					to: targetObj.id
				});
				await ctx.sendActivity({ identifier: follower.username }, targetObj, followActivity);
			} catch {
				// Best-effort follow migration delivery
			}
		}
	}

	return true;
}

federation
	.setActorDispatcher('/users/{identifier}', async (ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;

		const keys = await ctx.getActorKeyPairs(identifier);
		const profileAttachments: PropertyValue[] = [
			new PropertyValue({
				name: 'Fediverse',
				value: row.account.mastodonActorUri
			}),
			new PropertyValue({
				name: 'Current Rotation',
				value: `${ctx.origin}/users/${encodeURIComponent(identifier)}/rotation`
			})
		];
		if (row.actor.featuredItemJson) {
			try {
				const pin = JSON.parse(row.actor.featuredItemJson) as FeaturedPin;
				if (pin?.title) {
					profileAttachments.push(
						new PropertyValue({
							name: `Featured ${pin.type}`,
							value: pin.subtitle ? `${pin.title} — ${pin.subtitle}` : pin.title
						})
					);
				}
			} catch {
				// ignore malformed featured JSON
			}
		}

		let alsoKnownAs: URL[] = [];
		if (row.actor.alsoKnownAsJson) {
			try {
				const parsedAka = JSON.parse(row.actor.alsoKnownAsJson) as unknown;
				if (Array.isArray(parsedAka)) {
					alsoKnownAs = parsedAka
						.filter((u): u is string => typeof u === 'string' && u.startsWith('http'))
						.map((u) => new URL(u));
				}
			} catch {
				alsoKnownAs = [];
			}
		}

		return new Person({
			id: ctx.getActorUri(identifier),
			preferredUsername: row.account.username,
			name: row.actor.displayName || row.account.username,
			summary: row.actor.summary || `FediScrobble profile for ${row.actor.handle}`,
			url: new URL(`/users/${encodeURIComponent(identifier)}`, ctx.origin),
			inbox: ctx.getInboxUri(identifier),
			outbox: ctx.getOutboxUri(identifier),
			followers: ctx.getFollowersUri(identifier),
			following: ctx.getFollowingUri(identifier),
			featured: ctx.getFeaturedUri(identifier),
			aliases: alsoKnownAs.length > 0 ? alsoKnownAs : undefined,
			successor: row.actor.movedToUri ? new URL(row.actor.movedToUri) : undefined,
			attachments: profileAttachments,
			endpoints: new Endpoints({
				sharedInbox: ctx.getInboxUri()
			}),
			icon: row.actor.avatarUrl ? new Image({ url: new URL(row.actor.avatarUrl) }) : undefined,
			publicKeys: keys.map((k) => k.cryptographicKey),
			assertionMethods: keys.map((k) => k.multikey)
		});
	})
	.setKeyPairsDispatcher(async (_ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return [];

		if (
			row.actor.rsaPublicKeyJwk &&
			row.actor.rsaPrivateKeyJwk &&
			row.actor.ed25519PublicKeyJwk &&
			row.actor.ed25519PrivateKeyJwk
		) {
			return [
				{
					publicKey: await importJwk(JSON.parse(row.actor.rsaPublicKeyJwk) as JsonWebKey, 'public'),
					privateKey: await importJwk(
						JSON.parse(row.actor.rsaPrivateKeyJwk) as JsonWebKey,
						'private'
					)
				},
				{
					publicKey: await importJwk(
						JSON.parse(row.actor.ed25519PublicKeyJwk) as JsonWebKey,
						'public'
					),
					privateKey: await importJwk(
						JSON.parse(row.actor.ed25519PrivateKeyJwk) as JsonWebKey,
						'private'
					)
				}
			];
		}

		let pending = keyGenInFlight.get(row.actor.id);
		if (!pending) {
			pending = (async () => {
				const rsa = await generateCryptoKeyPair('RSASSA-PKCS1-v1_5');
				const ed25519 = await generateCryptoKeyPair('Ed25519');

				await db
					.update(actors)
					.set({
						rsaPublicKeyJwk: JSON.stringify(await exportJwk(rsa.publicKey)),
						rsaPrivateKeyJwk: JSON.stringify(await exportJwk(rsa.privateKey)),
						ed25519PublicKeyJwk: JSON.stringify(await exportJwk(ed25519.publicKey)),
						ed25519PrivateKeyJwk: JSON.stringify(await exportJwk(ed25519.privateKey)),
						updatedAt: new Date()
					})
					.where(eq(actors.id, row.actor.id));

				return [rsa, ed25519];
			})().finally(() => {
				keyGenInFlight.delete(row.actor.id);
			});
			keyGenInFlight.set(row.actor.id, pending);
		}
		return pending;
	});

const keyGenInFlight = new Map<
	string,
	Promise<Array<{ publicKey: CryptoKey; privateKey: CryptoKey }>>
>();

federation.setObjectDispatcher(
	Listen,
	'/users/{identifier}/listens/{id}',
	async (ctx, { identifier, id }) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;

		const [play] = await db
			.select()
			.from(scrobbles)
			.where(and(eq(scrobbles.id, id), eq(scrobbles.actorId, row.actor.id)))
			.limit(1);

		if (!play || (play.visibility !== 'public' && play.visibility !== 'unlisted')) {
			return null;
		}

		return buildListenActivity(ctx.origin, row.account.username, {
			scrobbleId: play.id,
			actorId: row.actor.id,
			trackName: play.trackName,
			artistName: play.artistName,
			albumName: play.albumName,
			durationMs: play.durationMs,
			releaseMbid: null,
			recordingMbid: null,
			visibility: play.visibility,
			listenedAt: play.listenedAt
		});
	}
);

federation
	.setFollowersDispatcher('/users/{identifier}/followers', async (_ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;

		const followerRows = await db
			.select({ follower: actors })
			.from(apFollows)
			.innerJoin(actors, eq(apFollows.followerActorId, actors.id))
			.where(and(eq(apFollows.targetActorId, row.actor.id), eq(apFollows.state, 'accepted')));

		const items: Recipient[] = followerRows
			.filter((r) => Boolean(r.follower.inboxUri))
			.map((r) => ({
				id: new URL(r.follower.uri),
				inboxId: r.follower.inboxUri ? new URL(r.follower.inboxUri) : null,
				endpoints: r.follower.sharedInboxUri
					? { sharedInbox: new URL(r.follower.sharedInboxUri) }
					: null
			}));

		return { items };
	})
	.setCounter(async (_ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return 0;
		const [res] = await db
			.select({ c: sql<number>`count(*)` })
			.from(apFollows)
			.where(and(eq(apFollows.targetActorId, row.actor.id), eq(apFollows.state, 'accepted')));
		return Number(res?.c ?? 0);
	});

federation
	.setFollowingDispatcher('/users/{identifier}/following', async (_ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;

		const followingRows = await db
			.select({ uri: actors.uri })
			.from(apFollows)
			.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
			.where(and(eq(apFollows.followerActorId, row.actor.id), eq(apFollows.state, 'accepted')));

		return {
			items: followingRows.map((r) => new URL(r.uri))
		};
	})
	.setCounter(async (_ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return 0;
		const [res] = await db
			.select({ c: sql<number>`count(*)` })
			.from(apFollows)
			.where(and(eq(apFollows.followerActorId, row.actor.id), eq(apFollows.state, 'accepted')));
		return Number(res?.c ?? 0);
	});

federation.setFeaturedDispatcher('/users/{identifier}/featured', async (ctx, identifier) => {
	const row = await findLocalUserByUsername(identifier);
	if (!row) return null;
	if (!row.actor.featuredItemJson) return { items: [] };

	try {
		const pin = JSON.parse(row.actor.featuredItemJson) as FeaturedPin;
		if (!pin?.title) return { items: [] };
		const note = new Note({
			id: new URL(`/users/${encodeURIComponent(identifier)}#featured`, ctx.origin),
			attribution: ctx.getActorUri(identifier),
			content: `Pinned ${pin.type}: ${pin.title}${pin.subtitle ? ` — ${pin.subtitle}` : ''}`,
			to: PUBLIC_COLLECTION
		});
		return { items: [note] };
	} catch {
		return { items: [] };
	}
});

federation.setOutboxDispatcher('/users/{identifier}/outbox', async (ctx, identifier) => {
	const row = await findLocalUserByUsername(identifier);
	if (!row) return null;

	const publicScrobbles = await db
		.select({
			scrobble: scrobbles,
			mbid: releases.mbid
		})
		.from(scrobbles)
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(and(eq(scrobbles.actorId, row.actor.id), eq(scrobbles.visibility, 'public')))
		.orderBy(desc(scrobbles.listenedAt))
		.limit(20);

	const items = publicScrobbles.map(({ scrobble, mbid }) =>
		buildListenActivity(ctx.origin, identifier, {
			scrobbleId: scrobble.id,
			actorId: row.actor.id,
			trackName: scrobble.trackName,
			artistName: scrobble.artistName,
			albumName: scrobble.albumName,
			durationMs: scrobble.durationMs,
			releaseMbid: mbid ?? null,
			recordingMbid: null,
			visibility: 'public',
			listenedAt: scrobble.listenedAt
		})
	);

	return { items };
});

federation
	.setInboxListeners('/users/{identifier}/inbox', '/inbox')
	.on(Follow, async (ctx, follow) => {
		if (!follow.id || !follow.objectId) return;
		const parsedTarget = ctx.parseUri(follow.objectId);
		if (parsedTarget?.type !== 'actor') return;

		const localTarget = await findLocalUserByUsername(parsedTarget.identifier);
		if (!localTarget) return;

		const follower = await follow.getActor(ctx);
		if (!follower || !isActor(follower)) return;

		const storedFollower = await upsertRemoteActor(follower);
		if (!storedFollower) return;

		await db
			.insert(apFollows)
			.values({
				followerActorId: storedFollower.id,
				targetActorId: localTarget.actor.id,
				state: 'accepted'
			})
			.onConflictDoUpdate({
				target: [apFollows.followerActorId, apFollows.targetActorId],
				set: { state: 'accepted' }
			});

		await ctx.sendActivity(
			{ identifier: localTarget.account.username },
			follower,
			new Accept({
				id: new URL(
					`/users/${encodeURIComponent(localTarget.account.username)}/accepts/${crypto.randomUUID()}`,
					ctx.origin
				),
				actor: ctx.getActorUri(localTarget.account.username),
				to: follower.id,
				object: follow
			})
		);
	})
	.on(Accept, async (ctx, accept) => {
		const obj = await accept.getObject(ctx);
		if (!(obj instanceof Follow) || !obj.actorId || !obj.objectId) return;
		// Guard against third-party forged Accept(Follow)
		if (!accept.actorId || accept.actorId.href !== obj.objectId.href) return;

		const parsedFollower = ctx.parseUri(obj.actorId);
		if (parsedFollower?.type !== 'actor') return;
		const localFollower = await findLocalUserByUsername(parsedFollower.identifier);
		if (!localFollower) return;

		const [target] = await db
			.select()
			.from(actors)
			.where(eq(actors.uri, obj.objectId.href))
			.limit(1);
		if (!target) return;

		await db
			.update(apFollows)
			.set({ state: 'accepted' })
			.where(
				and(
					eq(apFollows.followerActorId, localFollower.actor.id),
					eq(apFollows.targetActorId, target.id)
				)
			);
	})
	.on(Undo, async (ctx, undo) => {
		const obj = await undo.getObject(ctx);
		if (!(obj instanceof Follow) || !obj.actorId || !obj.objectId) return;
		// Guard against third-party forged Undo(Follow)
		if (!undo.actorId || undo.actorId.href !== obj.actorId.href) return;

		const parsedTarget = ctx.parseUri(obj.objectId);
		if (parsedTarget?.type !== 'actor') return;
		const localTarget = await findLocalUserByUsername(parsedTarget.identifier);
		if (!localTarget) return;

		const [follower] = await db
			.select()
			.from(actors)
			.where(eq(actors.uri, obj.actorId.href))
			.limit(1);
		if (!follower) return;

		await db
			.delete(apFollows)
			.where(
				and(
					eq(apFollows.followerActorId, follower.id),
					eq(apFollows.targetActorId, localTarget.actor.id)
				)
			);
	})
	.on(Listen, async (ctx, listen) => {
		await ingestRemoteListenActivity(ctx, listen);
	})
	.on(Announce, async (ctx, announce) => {
		if (!announce.actorId) return;
		// Only ingest relayed Announces from subscribed, enabled relays
		const [relay] = await db
			.select({ id: relaySubscriptions.id })
			.from(relaySubscriptions)
			.where(
				and(
					eq(relaySubscriptions.relayUri, announce.actorId.href),
					eq(relaySubscriptions.enabled, true)
				)
			)
			.limit(1);
		if (!relay) return;

		// Dereference from the authoritative origin to prevent inline Announce(Listen) spoofing
		const targetId = announce.objectId;
		if (!targetId || isPrivateHost(targetId.hostname)) return;
		const verifiedObj = await ctx.lookupObject(targetId);
		if (
			verifiedObj instanceof Listen &&
			verifiedObj.id &&
			verifiedObj.actorId &&
			verifiedObj.id.origin === verifiedObj.actorId.origin
		) {
			await ingestRemoteListenActivity(ctx, verifiedObj);
		}
	})
	.on(Move, async (ctx, move) => {
		await handleIncomingMoveActivity(ctx, move);
	});

federation.setNodeInfoDispatcher('/nodeinfo/2.1', async () => {
	const accounts = await db.select({ actorId: localAccounts.actorId }).from(localAccounts);
	const [scrobbleCount] = await db
		.select({ c: sql<number>`count(*)` })
		.from(scrobbles)
		.innerJoin(actors, eq(scrobbles.actorId, actors.id))
		.where(and(eq(actors.isLocal, true), inArray(scrobbles.visibility, ['public', 'unlisted'])));
	return {
		software: {
			name: 'fediscrobble',
			version: '0.4.0',
			homepage: new URL('https://fediscrobble.app')
		},
		protocols: ['activitypub'],
		usage: {
			users: {
				total: accounts.length
			},
			localPosts: Number(scrobbleCount?.c ?? 0),
			localComments: 0
		},
		openRegistrations: true
	};
});

export async function emitListenForScrobble(
	payload: FederatedScrobblePayload
): Promise<string | null> {
	const [localRow] = await db
		.select({ username: localAccounts.username })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, payload.actorId))
		.limit(1);

	if (!localRow) return null;

	const origin = getPublicOrigin();
	const ctx = federation.createContext(new URL(origin), undefined);
	const activity = buildListenActivity(origin, localRow.username, payload);

	await ctx.sendActivity({ identifier: localRow.username }, 'followers', activity, {
		preferSharedInbox: true
	});

	if (payload.visibility === 'public') {
		const relays = await db
			.select()
			.from(relaySubscriptions)
			.where(eq(relaySubscriptions.enabled, true));

		if (relays.length > 0) {
			const relayRecipients: Recipient[] = relays.map((r) => ({
				id: new URL(r.relayUri),
				inboxId: new URL(r.inboxUri)
			}));
			await ctx.sendActivity({ identifier: localRow.username }, relayRecipients, activity);
		}
	}

	return activity.id?.href ?? null;
}

registerScrobbleFederationHook(emitListenForScrobble);

export async function followActorByHandleOrUri(
	localActorId: string,
	localUsername: string,
	rawTarget: string
): Promise<{ targetHandle: string; state: string }> {
	const trimmed = rawTarget.trim();
	if (!trimmed) {
		throw new Error('Enter a handle (@user@domain) or Actor URL');
	}

	const origin = getPublicOrigin();
	const localHost = new URL(origin).host.toLowerCase();
	const isDirectUrl = trimmed.startsWith('http://') || trimmed.startsWith('https://');

	// Check if targeting another local user on this node (handle or local actor URL)
	if (!isDirectUrl) {
		const cleanedHandle = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
		const parts = cleanedHandle.split('@');
		if (parts.length === 1 || (parts.length === 2 && parts[1].toLowerCase() === localHost)) {
			const targetLocal = await findLocalUserByUsername(parts[0].toLowerCase());
			if (!targetLocal) {
				throw new Error(`Local listener @${parts[0]} not found`);
			}
			if (targetLocal.actor.id === localActorId) {
				throw new Error('You cannot follow yourself');
			}
			await db
				.insert(apFollows)
				.values({
					followerActorId: localActorId,
					targetActorId: targetLocal.actor.id,
					state: 'accepted'
				})
				.onConflictDoUpdate({
					target: [apFollows.followerActorId, apFollows.targetActorId],
					set: { state: 'accepted' }
				});
			return { targetHandle: targetLocal.actor.handle, state: 'accepted' };
		}
	}

	const ctx = federation.createContext(new URL(origin), undefined);
	const lookupArg = isDirectUrl
		? assertPublicHttpUrl(trimmed, 'actor URL').href
		: trimmed.startsWith('@')
			? trimmed
			: `@${trimmed}`;

	const remoteObj = await ctx.lookupObject(lookupArg);
	if (!remoteObj || !isActor(remoteObj) || !remoteObj.id) {
		throw new Error(`Could not resolve ActivityPub actor for ${trimmed}`);
	}

	const storedTarget = await upsertRemoteActor(remoteObj);
	if (!storedTarget) {
		throw new Error('Failed to store remote actor');
	}
	if (storedTarget.id === localActorId) {
		throw new Error('You cannot follow yourself');
	}

	const [existingFollow] = await db
		.select({ state: apFollows.state })
		.from(apFollows)
		.where(
			and(eq(apFollows.followerActorId, localActorId), eq(apFollows.targetActorId, storedTarget.id))
		)
		.limit(1);

	if (existingFollow?.state === 'accepted') {
		return { targetHandle: storedTarget.handle, state: 'accepted' };
	}

	await db
		.insert(apFollows)
		.values({
			followerActorId: localActorId,
			targetActorId: storedTarget.id,
			state: 'pending'
		})
		.onConflictDoNothing();

	const followActivity = new Follow({
		id: new URL(
			`/users/${encodeURIComponent(localUsername)}/follows/${crypto.randomUUID()}`,
			origin
		),
		actor: ctx.getActorUri(localUsername),
		object: remoteObj.id,
		to: remoteObj.id
	});

	await ctx.sendActivity({ identifier: localUsername }, remoteObj, followActivity);
	return { targetHandle: storedTarget.handle, state: 'pending' };
}

export async function unfollowByFollowId(
	localActorId: string,
	localUsername: string,
	followId: string
): Promise<void> {
	const [row] = await db
		.select({
			followId: apFollows.id,
			target: actors
		})
		.from(apFollows)
		.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
		.where(and(eq(apFollows.id, followId), eq(apFollows.followerActorId, localActorId)))
		.limit(1);

	if (!row) return;

	await db
		.delete(apFollows)
		.where(and(eq(apFollows.id, followId), eq(apFollows.followerActorId, localActorId)));

	if (
		!row.target.isLocal &&
		row.target.inboxUri &&
		process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1'
	) {
		try {
			const origin = getPublicOrigin();
			const ctx = federation.createContext(new URL(origin), undefined);
			const targetUri = new URL(row.target.uri);
			const recipient: Recipient = {
				id: targetUri,
				inboxId: new URL(row.target.inboxUri),
				endpoints: row.target.sharedInboxUri
					? { sharedInbox: new URL(row.target.sharedInboxUri) }
					: null
			};
			const undoActivity = new Undo({
				id: new URL(
					`/users/${encodeURIComponent(localUsername)}/undos/${crypto.randomUUID()}`,
					origin
				),
				actor: ctx.getActorUri(localUsername),
				to: targetUri,
				object: new Follow({
					actor: ctx.getActorUri(localUsername),
					object: targetUri
				})
			});
			await ctx.sendActivity({ identifier: localUsername }, recipient, undoActivity);
		} catch {
			// Best-effort Undo delivery
		}
	}
}

export async function subscribeMusicRelay(
	localUsername: string,
	rawRelayUri: string
): Promise<{ relayUri: string; inboxUri: string }> {
	const parsed = assertPublicHttpUrl(rawRelayUri, 'relay URL');

	const origin = getPublicOrigin();
	const ctx = federation.createContext(new URL(origin), undefined);
	const relayObj = await ctx.lookupObject(parsed);
	if (!relayObj || !isActor(relayObj) || !relayObj.id) {
		throw new Error('Could not resolve ActivityPub relay actor');
	}

	const inboxUri = relayObj.endpoints?.sharedInbox?.href ?? relayObj.inboxId?.href;
	if (!inboxUri) {
		throw new Error('Relay actor has no inbox URI');
	}

	await db
		.insert(relaySubscriptions)
		.values({
			relayUri: relayObj.id.href,
			inboxUri,
			enabled: true
		})
		.onConflictDoUpdate({
			target: relaySubscriptions.relayUri,
			set: { inboxUri, enabled: true }
		});

	const followRelay = new Follow({
		id: new URL(
			`/users/${encodeURIComponent(localUsername)}/relays/${crypto.randomUUID()}`,
			origin
		),
		actor: ctx.getActorUri(localUsername),
		object: PUBLIC_COLLECTION,
		to: relayObj.id
	});

	await ctx.sendActivity({ identifier: localUsername }, relayObj, followRelay);
	return { relayUri: relayObj.id.href, inboxUri };
}

export async function unsubscribeMusicRelay(localUsername: string, relayId: string): Promise<void> {
	const [relay] = await db
		.select()
		.from(relaySubscriptions)
		.where(eq(relaySubscriptions.id, relayId))
		.limit(1);

	if (!relay) return;

	await db.delete(relaySubscriptions).where(eq(relaySubscriptions.id, relayId));

	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
		try {
			const origin = getPublicOrigin();
			const ctx = federation.createContext(new URL(origin), undefined);
			const relayUri = new URL(relay.relayUri);
			const recipient: Recipient = {
				id: relayUri,
				inboxId: new URL(relay.inboxUri)
			};
			const undoActivity = new Undo({
				id: new URL(
					`/users/${encodeURIComponent(localUsername)}/relays/undo-${crypto.randomUUID()}`,
					origin
				),
				actor: ctx.getActorUri(localUsername),
				to: relayUri,
				object: new Follow({
					actor: ctx.getActorUri(localUsername),
					object: PUBLIC_COLLECTION
				})
			});
			await ctx.sendActivity({ identifier: localUsername }, recipient, undoActivity);
		} catch {
			// Best-effort Undo delivery
		}
	}
}

export async function shareSpinToFediverse(params: {
	actorId: string;
	username: string;
	instanceDomain: string;
	accessToken: string;
	trackName: string;
	artistName: string;
	albumName?: string;
	coverUrl?: string | null;
	comment?: string;
	postToMastodon?: boolean;
}): Promise<{ noteUri: string; mastodonUrl: string | null }> {
	const origin = getPublicOrigin();
	const profileUrl = `${origin}/users/${encodeURIComponent(params.username)}`;
	const spinLine = params.albumName
		? `Spinning "${params.trackName}" by ${params.artistName} (${params.albumName})`
		: `Spinning "${params.trackName}" by ${params.artistName}`;
	const plainStatus = params.comment?.trim()
		? `${params.comment.trim()}\n\n${spinLine}\n${profileUrl}`
		: `${spinLine}\n${profileUrl}`;

	const ctx = federation.createContext(new URL(origin), undefined);
	const followersUri = ctx.getFollowersUri(params.username);
	const noteId = new URL(
		`/users/${encodeURIComponent(params.username)}/notes/${crypto.randomUUID()}`,
		origin
	);
	const createId = new URL(`${noteId.href}/activity`);
	const published = Temporal.Instant.fromEpochMilliseconds(Date.now());

	const attachments: Image[] = [];
	if (params.coverUrl) {
		try {
			const coverParsed = new URL(params.coverUrl);
			attachments.push(
				new Image({
					url: coverParsed,
					name: `Album artwork for ${params.albumName || params.trackName} by ${params.artistName}`
				})
			);
		} catch {
			// ignore invalid cover URL
		}
	}

	const note = new Note({
		id: noteId,
		attribution: ctx.getActorUri(params.username),
		content: `<p>${escapeHtml(spinLine)}</p>${
			params.comment?.trim() ? `<p>${escapeHtml(params.comment.trim())}</p>` : ''
		}<p><a href="${escapeHtml(profileUrl)}">${escapeHtml(profileUrl)}</a></p>`,
		attachments,
		published,
		to: PUBLIC_COLLECTION,
		ccs: [followersUri]
	});

	const createActivity = new Create({
		id: createId,
		actor: ctx.getActorUri(params.username),
		object: note,
		published,
		to: PUBLIC_COLLECTION,
		ccs: [followersUri]
	});

	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
		await ctx.sendActivity({ identifier: params.username }, 'followers', createActivity, {
			preferSharedInbox: true
		});
	}

	let mastodonUrl: string | null = null;
	const mastodonToken = params.accessToken ? decryptSecret(params.accessToken) : '';
	if (params.postToMastodon && mastodonToken) {
		try {
			const resp = await fetch(`https://${params.instanceDomain}/api/v1/statuses`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${mastodonToken}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					status: plainStatus,
					visibility: 'public'
				}),
				signal: AbortSignal.timeout(10000)
			});
			if (resp.ok) {
				const data = (await resp.json()) as { url?: string };
				mastodonUrl = data.url ?? null;
			}
		} catch {
			// Best-effort Mastodon cross-post
		}
	}

	return { noteUri: noteId.href, mastodonUrl };
}

export async function publishCollageToFediverse(params: {
	username: string;
	instanceDomain: string;
	accessToken: string;
	size: 3 | 4 | 5;
	period: '7d' | '30d' | 'all';
	png: Buffer;
	altText: string;
	caption?: string;
	postToMastodon?: boolean;
}): Promise<{ noteUri: string; mastodonUrl: string | null }> {
	const origin = getPublicOrigin();
	const profileUrl = `${origin}/users/${encodeURIComponent(params.username)}`;
	const collageUrl = `${origin}/api/v1/actors/${encodeURIComponent(params.username)}/collage.png?size=${params.size}&period=${params.period}`;
	const periodText =
		params.period === '7d' ? 'this week' : params.period === '30d' ? 'this month' : 'all time';
	const defaultCaption = `My ${params.size}x${params.size} top albums (${periodText}) on FediScrobble`;
	const heading = params.caption?.trim() || defaultCaption;
	const plainStatus = `${heading}\n${profileUrl}`;

	const ctx = federation.createContext(new URL(origin), undefined);
	const followersUri = ctx.getFollowersUri(params.username);
	const noteId = new URL(
		`/users/${encodeURIComponent(params.username)}/notes/${crypto.randomUUID()}`,
		origin
	);
	const createId = new URL(`${noteId.href}/activity`);
	const published = Temporal.Instant.fromEpochMilliseconds(Date.now());

	const imageAttachment = new Image({
		url: new URL(collageUrl),
		mediaType: 'image/png',
		name: params.altText
	});

	const note = new Note({
		id: noteId,
		attribution: ctx.getActorUri(params.username),
		content: `<p>${escapeHtml(heading)}</p><p><a href="${escapeHtml(profileUrl)}">${escapeHtml(profileUrl)}</a></p>`,
		attachments: [imageAttachment],
		published,
		to: PUBLIC_COLLECTION,
		ccs: [followersUri]
	});

	const createActivity = new Create({
		id: createId,
		actor: ctx.getActorUri(params.username),
		object: note,
		published,
		to: PUBLIC_COLLECTION,
		ccs: [followersUri]
	});

	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
		await ctx.sendActivity({ identifier: params.username }, 'followers', createActivity, {
			preferSharedInbox: true
		});
	}

	let mastodonUrl: string | null = null;
	const mastodonToken = params.accessToken ? decryptSecret(params.accessToken) : '';
	if (params.postToMastodon && mastodonToken) {
		try {
			const mediaIds: string[] = [];
			const form = new FormData();
			form.append(
				'file',
				new Blob([new Uint8Array(params.png)], { type: 'image/png' }),
				'collage.png'
			);
			form.append('description', params.altText.slice(0, 1500));

			const mediaRes = await fetch(`https://${params.instanceDomain}/api/v2/media`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${mastodonToken}` },
				body: form,
				signal: AbortSignal.timeout(15000)
			});

			if (mediaRes.ok) {
				const mediaBody = (await mediaRes.json()) as { id?: string };
				if (mediaBody.id) {
					mediaIds.push(mediaBody.id);
				}
			}

			const statusRes = await fetch(`https://${params.instanceDomain}/api/v1/statuses`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${mastodonToken}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					status: plainStatus,
					visibility: 'public',
					...(mediaIds.length > 0 ? { media_ids: mediaIds } : {})
				}),
				signal: AbortSignal.timeout(10000)
			});

			if (statusRes.ok) {
				const statusData = (await statusRes.json()) as { url?: string };
				mastodonUrl = statusData.url ?? null;
			}
		} catch {
			// Best-effort Mastodon cross-post
		}
	}

	return { noteUri: noteId.href, mastodonUrl };
}

export async function setActorAlsoKnownAs(actorId: string, rawUris: string[]): Promise<string[]> {
	const cleaned = [
		...new Set(
			rawUris
				.map((u) => u.trim())
				.filter(Boolean)
				.slice(0, 5)
				.map((u) => assertPublicHttpUrl(u, 'alsoKnownAs actor URI').href)
		)
	];

	await db
		.update(actors)
		.set({
			alsoKnownAsJson: cleaned.length > 0 ? JSON.stringify(cleaned) : null,
			updatedAt: new Date()
		})
		.where(eq(actors.id, actorId));

	return cleaned;
}

export async function initiateAccountMove(
	actorId: string,
	username: string,
	rawTargetUri: string
): Promise<{ movedToUri: string; moveActivityUri: string }> {
	const targetParsed = assertPublicHttpUrl(rawTargetUri, 'target actor URI');
	const origin = getPublicOrigin();
	const ctx = federation.createContext(new URL(origin), undefined);
	const localActorUri = ctx.getActorUri(username);

	if (targetParsed.href === localActorUri.href) {
		throw new Error('Cannot migrate an account to itself');
	}

	const targetObj = await ctx.lookupObject(targetParsed);
	if (!targetObj || !isActor(targetObj) || !targetObj.id) {
		throw new Error('Could not resolve target ActivityPub actor');
	}

	const targetAka = targetObj.aliasIds.map((u: URL) => u.href);
	if (!targetAka.includes(localActorUri.href)) {
		throw new Error(
			`Target actor must list ${localActorUri.href} in its alsoKnownAs before moving`
		);
	}

	await db
		.update(actors)
		.set({
			movedToUri: targetObj.id.href,
			updatedAt: new Date()
		})
		.where(eq(actors.id, actorId));

	const moveId = new URL(
		`/users/${encodeURIComponent(username)}/moves/${crypto.randomUUID()}`,
		origin
	);
	const moveActivity = new Move({
		id: moveId,
		actor: localActorUri,
		object: localActorUri,
		target: targetObj.id,
		to: ctx.getFollowersUri(username),
		published: Temporal.Instant.fromEpochMilliseconds(Date.now())
	});

	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
		await ctx.sendActivity({ identifier: username }, 'followers', moveActivity, {
			preferSharedInbox: true
		});
	}

	return {
		movedToUri: targetObj.id.href,
		moveActivityUri: moveId.href
	};
}

export async function cancelAccountMove(actorId: string): Promise<void> {
	await db
		.update(actors)
		.set({ movedToUri: null, updatedAt: new Date() })
		.where(eq(actors.id, actorId));
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}
