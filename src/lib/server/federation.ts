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
	Application,
	Audio,
	Collection,
	Create,
	Delete,
	Endpoints,
	Follow,
	Image,
	Listen,
	Move,
	Note,
	PUBLIC_COLLECTION,
	Person,
	PropertyValue,
	Reject,
	Undo,
	Update,
	isActor,
	type Actor,
	type Recipient
} from '@fedify/vocab';
import { SqliteKvStore, SqliteMessageQueue } from '@fedify/sqlite';
import { and, desc, eq, inArray, isNotNull, lt, or, sql } from 'drizzle-orm';
import { getAllowedInstances, sanitizeAvatarUrl } from './auth';
import { getStatsPeriodCaptionLabel, type StatsPeriod } from '#lib/stats-period';
import { decryptSecret, encryptSecret } from './crypto';
import { db, fedifySqlite } from './db';
import {
	actors,
	apFollows,
	apNotes,
	collageSnapshots,
	localAccounts,
	mirrors,
	oauthApps,
	relaySubscriptions,
	releases,
	scrobbles
} from './db/schema';
import { revokeAtProtoOAuthToken } from './atproto-oauth';
import {
	recordScrobble,
	registerScrobbleDeleteFederationHook,
	registerScrobbleEditFederationHook,
	registerScrobbleFederationHook,
	updateNowPlaying,
	updateScrobbleMetadata,
	type FederatedScrobblePayload
} from './scrobble';
import { assertPublicHttpUrl, getPublicOrigin, isPrivateHost, safePublicFetch } from './url';

export const INSTANCE_ACTOR_IDENTIFIER = '__instance__';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeUuid(raw: string | null | undefined): string | null {
	if (!raw || typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	return UUID_RE.test(trimmed) ? trimmed : null;
}

function sanitizePublicEndpointUrl(raw: string | null | undefined): string | null {
	if (!raw) return null;
	try {
		return assertPublicHttpUrl(raw, 'endpoint URL').href;
	} catch {
		return null;
	}
}

function inferImageMediaType(url: string): string {
	try {
		const pathname = new URL(url).pathname.toLowerCase();
		if (pathname.endsWith('.png')) return 'image/png';
		if (pathname.endsWith('.webp')) return 'image/webp';
		if (pathname.endsWith('.gif')) return 'image/gif';
	} catch {
		// fall through to default
	}
	return 'image/jpeg';
}

async function getOptionalSignedDocumentLoader(ctx: Context<void>, identifier: string) {
	if (typeof ctx.getDocumentLoader !== 'function') return undefined;
	try {
		return await ctx.getDocumentLoader({ identifier });
	} catch {
		return undefined;
	}
}

if (typeof (globalThis as { Temporal?: unknown }).Temporal === 'undefined') {
	(globalThis as { Temporal?: unknown }).Temporal = TemporalPolyfill;
}

export type MastodonCrossPostMode = 'boost' | 'native';

function isHiddenFromDiscovery(prefsJson: string | null | undefined): boolean {
	if (!prefsJson) return false;
	try {
		const parsed = JSON.parse(prefsJson) as { hideFromNeighbors?: unknown };
		return Boolean(parsed.hideFromNeighbors);
	} catch {
		return false;
	}
}

function buildFeaturedPinNote(
	origin: string,
	identifier: string,
	actor: { featuredItemJson: string | null; updatedAt: Date }
): Note | null {
	if (!actor.featuredItemJson) return null;
	try {
		const pin = JSON.parse(actor.featuredItemJson) as FeaturedPin;
		if (!pin?.title) return null;
		const pinText = `Pinned ${pin.type}: ${pin.title}${pin.subtitle ? ` — ${pin.subtitle}` : ''}`;
		return new Note({
			id: new URL(`/users/${encodeURIComponent(identifier)}/notes/featured`, origin),
			attribution: new URL(`/users/${encodeURIComponent(identifier)}`, origin),
			content: `<p>${escapeHtml(pinText)}</p>`,
			published: Temporal.Instant.fromEpochMilliseconds(actor.updatedAt.getTime()),
			to: PUBLIC_COLLECTION
		});
	} catch {
		return null;
	}
}

export interface FeaturedPin {
	type: 'album' | 'track' | 'artist';
	title: string;
	subtitle?: string;
	url?: string;
}

export { getPublicOrigin };

export const federation = createFederation<void>({
	kv: new SqliteKvStore(fedifySqlite),
	queue: new SqliteMessageQueue(fedifySqlite),
	...(process.env.PUBLIC_ORIGIN ? { origin: getPublicOrigin() } : {})
});

async function findLocalUserByUsername(username: string) {
	const cleaned = username.trim().toLowerCase();
	if (!cleaned) return null;
	const [row] = await db
		.select({ actor: actors, account: localAccounts })
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(sql`lower(${localAccounts.username}) = ${cleaned}`)
		.limit(1);
	return row ?? null;
}

async function findRemoteActorByUri(actorUri: string) {
	const [row] = await db
		.select({ id: actors.id })
		.from(actors)
		.where(and(eq(actors.uri, actorUri), eq(actors.isLocal, false)))
		.limit(1);
	return row ?? null;
}

async function ensureInstanceActorRow(originFallback?: string) {
	const origin = getPublicOrigin(originFallback);
	const host = new URL(origin).host;
	const uri = `${origin}/users/${INSTANCE_ACTOR_IDENTIFIER}`;
	const handle = `@${INSTANCE_ACTOR_IDENTIFIER}@${host}`;

	const [existing] = await db.select().from(actors).where(eq(actors.uri, uri)).limit(1);
	if (existing) return existing;

	await db
		.insert(actors)
		.values({
			uri,
			handle,
			displayName: 'FediScrobble',
			summary: 'FediScrobble instance actor',
			isLocal: true,
			inboxUri: `${uri}/inbox`,
			sharedInboxUri: `${origin}/inbox`
		})
		.onConflictDoNothing({ target: actors.uri });

	const [created] = await db.select().from(actors).where(eq(actors.uri, uri)).limit(1);
	if (!created) {
		throw new Error('Failed to initialize instance actor');
	}
	return created;
}

async function upsertRemoteActor(remote: Actor): Promise<typeof actors.$inferSelect | null> {
	if (!remote.id) return null;
	const uri = remote.id.href;
	const host = remote.id.host;
	const pref = remote.preferredUsername?.toString() || 'listener';
	const handle = `@${pref}@${host}`;
	const displayName = remote.name?.toString() || pref;
	const summary = remote.summary?.toString() || '';
	const inboxUri = sanitizePublicEndpointUrl(remote.inboxId?.href);
	const sharedInboxUri = sanitizePublicEndpointUrl(remote.endpoints?.sharedInbox?.href);

	let avatarUrl: string | null = null;
	const icon = await remote.getIcon();
	if (icon?.url instanceof URL) {
		avatarUrl = sanitizeAvatarUrl(icon.url.href);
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

	const mbUrls: URL[] = [];
	if (payload.recordingMbid) {
		mbUrls.push(
			new URL(`https://musicbrainz.org/recording/${encodeURIComponent(payload.recordingMbid)}`)
		);
	}
	if (payload.releaseMbid) {
		mbUrls.push(
			new URL(`https://musicbrainz.org/release/${encodeURIComponent(payload.releaseMbid)}`)
		);
	}
	if (Array.isArray(payload.artistMbids)) {
		for (const artist of payload.artistMbids) {
			if (artist?.mbid) {
				mbUrls.push(new URL(`https://musicbrainz.org/artist/${encodeURIComponent(artist.mbid)}`));
			}
		}
	}

	const summaryText = payload.albumName
		? `${payload.artistName} - ${payload.albumName}`
		: payload.artistName;

	const contentHtml = payload.albumName
		? `<p>Listened to <strong>${escapeHtml(payload.trackName)}</strong> by ${escapeHtml(payload.artistName)} (${escapeHtml(payload.albumName)})</p>`
		: `<p>Listened to <strong>${escapeHtml(payload.trackName)}</strong> by ${escapeHtml(payload.artistName)}</p>`;

	const to = payload.visibility === 'public' ? PUBLIC_COLLECTION : followersUri;
	const ccs =
		payload.visibility === 'public'
			? [followersUri]
			: payload.visibility === 'unlisted'
				? [PUBLIC_COLLECTION]
				: [];

	const contexts: Collection[] = [];
	if (payload.albumName) {
		contexts.push(
			new Collection({
				...(payload.releaseMbid
					? {
							id: new URL(
								`https://musicbrainz.org/release/${encodeURIComponent(payload.releaseMbid)}`
							)
						}
					: {}),
				name: payload.albumName
			})
		);
	}

	const audio = new Audio({
		id: audioUri,
		name: payload.trackName,
		summary: summaryText,
		content: contentHtml,
		attributions: [new Person({ name: payload.artistName })],
		...(contexts.length > 0 ? { contexts } : {}),
		duration:
			payload.durationMs && payload.durationMs > 0
				? Temporal.Duration.from({ milliseconds: payload.durationMs })
				: undefined,
		...(mbUrls.length > 0 ? { urls: mbUrls } : {}),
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

function extractMbidFromUrl(raw: string, kind: 'recording' | 'release'): string | null {
	const match = raw.match(new RegExp(`musicbrainz\\.org/${kind}/([0-9a-f-]{36})`, 'i'));
	return match?.[1] ? sanitizeUuid(match[1]) : null;
}

export async function parseIncomingListen(listen: Listen, audio: Audio) {
	const rawName = audio.name?.toString()?.trim() || '';
	let trackName = rawName;
	let artistName = '';
	let albumName = '';
	let durationMs: number | null = null;
	let releaseMbid: string | null = null;
	let recordingMbid: string | null = null;

	// 1. Standard ActivityStreams 2.0 attributedTo (artists)
	try {
		const artistNames: string[] = [];
		for await (const attr of audio.getAttributions()) {
			const name = attr?.name?.toString()?.trim();
			if (name) artistNames.push(name);
		}
		if (artistNames.length > 0) {
			artistName = artistNames.join(', ');
		}
	} catch {
		// ignore remote attribution resolution failures
	}

	// 2. Standard ActivityStreams 2.0 context (album + MusicBrainz release ID)
	try {
		for await (const ctxObj of audio.getContexts()) {
			const ctxName = ctxObj?.name?.toString()?.trim();
			if (ctxName && !albumName) {
				albumName = ctxName;
			}
			const ctxId = ctxObj?.id?.href;
			if (ctxId && !releaseMbid) {
				releaseMbid = extractMbidFromUrl(ctxId, 'release');
			}
		}
	} catch {
		// ignore remote context resolution failures
	}

	// 3. Extract MusicBrainz recording/release URLs from audio.urls
	for (const u of audio.urls) {
		const href = u instanceof URL ? u.href : u.href?.href;
		if (!href) continue;
		if (!recordingMbid) recordingMbid = extractMbidFromUrl(href, 'recording');
		if (!releaseMbid) releaseMbid = extractMbidFromUrl(href, 'release');
	}

	// 4. Backward-compatible JSON-in-content support from legacy FediScrobble peers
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
			if (parsed.trackName && !trackName) trackName = parsed.trackName.trim();
			if (parsed.artistName && !artistName) artistName = parsed.artistName.trim();
			if (parsed.albumName && !albumName) albumName = parsed.albumName.trim();
			if (typeof parsed.durationMs === 'number' && !durationMs) durationMs = parsed.durationMs;
			if (parsed.releaseMbid && !releaseMbid) releaseMbid = sanitizeUuid(parsed.releaseMbid);
			if (parsed.recordingMbid && !recordingMbid) {
				recordingMbid = sanitizeUuid(parsed.recordingMbid);
			}
		} catch {
			// Fall back to summary parsing
		}
	}

	// 5. Fallback to summary ("Artist - Album")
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

export async function ingestRemoteListenActivity(
	ctx: Context<void>,
	listen: Listen,
	options?: { fromRelay?: boolean }
): Promise<boolean> {
	const remoteActor = await listen.getActor(ctx);
	if (!remoteActor || !isActor(remoteActor) || !remoteActor.id) return false;

	// Require non-null Listen ID matching the claimed actor's origin
	if (!listen.id || listen.id.origin !== remoteActor.id.origin) {
		return false;
	}

	const obj = await listen.getObject(ctx);
	if (!(obj instanceof Audio)) return false;

	const storedActor = await upsertRemoteActor(remoteActor);
	if (!storedActor || storedActor.isLocal) return false;

	const toIds = [...listen.toIds.map((u) => u.href), ...listen.ccIds.map((u) => u.href)];
	const isPublic = toIds.includes(PUBLIC_COLLECTION.href);
	const isDirectPublic = listen.toIds.some((u) => u.href === PUBLIC_COLLECTION.href);
	const remoteFollowersHref = remoteActor.followersId?.href ?? null;
	const isFollowersAddressed = Boolean(remoteFollowersHref && toIds.includes(remoteFollowersHref));

	let visibility: 'public' | 'unlisted' | 'followers';
	if (isDirectPublic) {
		visibility = 'public';
	} else if (isPublic) {
		visibility = 'unlisted';
	} else if (isFollowersAddressed) {
		visibility = 'followers';
	} else {
		// Reject private/direct-only listens not addressed to public or followers
		return false;
	}

	if (options?.fromRelay) {
		// Relays may only syndicate public listens
		if (visibility !== 'public') return false;
	} else {
		// Direct inbox Listen: require at least one local user with an accepted follow of this actor
		const [localFollower] = await db
			.select({ id: apFollows.id })
			.from(apFollows)
			.innerJoin(localAccounts, eq(apFollows.followerActorId, localAccounts.actorId))
			.where(and(eq(apFollows.targetActorId, storedActor.id), eq(apFollows.state, 'accepted')))
			.limit(1);
		if (!localFollower) return false;
	}

	const parsed = await parseIncomingListen(listen, obj);
	if (!parsed.trackName || !parsed.artistName) return false;

	// Clamp future-dated timestamps (> 10 minutes ahead) to prevent leaderboard pinning
	const nowMs = Date.now();
	if (parsed.listenedAt.getTime() > nowMs + 10 * 60 * 1000) {
		parsed.listenedAt = new Date(nowMs);
	}

	const safeReleaseMbid = sanitizeUuid(parsed.releaseMbid);
	const safeRecordingMbid = sanitizeUuid(parsed.recordingMbid);

	await recordScrobble(storedActor.id, {
		...parsed,
		releaseMbid: safeReleaseMbid,
		recordingMbid: safeRecordingMbid,
		visibility,
		source: 'activitypub',
		apActivityUri: listen.id.href,
		skipFederation: true
	});

	if (Math.abs(nowMs - parsed.listenedAt.getTime()) < 5 * 60 * 1000) {
		await updateNowPlaying(storedActor.id, {
			...parsed,
			releaseMbid: safeReleaseMbid,
			visibility
		});
	}
	return true;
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

	// Migrate all local users with accepted follows from oldActor to newActor
	const localFollowers = await db
		.select({
			followId: apFollows.id,
			followerActorId: apFollows.followerActorId,
			username: localAccounts.username
		})
		.from(apFollows)
		.innerJoin(localAccounts, eq(apFollows.followerActorId, localAccounts.actorId))
		.where(and(eq(apFollows.targetActorId, oldActor.id), eq(apFollows.state, 'accepted')));

	for (const follower of localFollowers) {
		await db.delete(apFollows).where(eq(apFollows.id, follower.followId));

		// Send Undo(Follow) to oldActor so the old server stops delivering to us
		if (oldActor.inboxUri && process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
			try {
				const oldUri = new URL(oldActor.uri);
				const oldRecipient: Recipient = {
					id: oldUri,
					inboxId: new URL(oldActor.inboxUri),
					endpoints: oldActor.sharedInboxUri
						? { sharedInbox: new URL(oldActor.sharedInboxUri) }
						: null
				};
				await ctx.sendActivity(
					{ identifier: follower.username },
					oldRecipient,
					new Undo({
						id: new URL(
							`/users/${encodeURIComponent(follower.username)}/undos/${crypto.randomUUID()}`,
							ctx.origin
						),
						actor: ctx.getActorUri(follower.username),
						to: oldUri,
						object: new Follow({
							actor: ctx.getActorUri(follower.username),
							object: oldUri
						})
					})
				);
			} catch {
				// Best-effort Undo(Follow) delivery
			}
		}

		if (follower.followerActorId === newActor.id) continue;

		const followActivityUri = !newActor.isLocal
			? new URL(
					`/users/${encodeURIComponent(follower.username)}/follows/${crypto.randomUUID()}`,
					ctx.origin
				).href
			: null;

		const inserted = await db
			.insert(apFollows)
			.values({
				followerActorId: follower.followerActorId,
				targetActorId: newActor.id,
				state: newActor.isLocal ? 'accepted' : 'pending',
				followActivityUri
			})
			.onConflictDoNothing()
			.returning({ id: apFollows.id });

		if (
			inserted.length > 0 &&
			!newActor.isLocal &&
			followActivityUri &&
			process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1'
		) {
			try {
				const followActivity = new Follow({
					id: new URL(followActivityUri),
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
		if (identifier === INSTANCE_ACTOR_IDENTIFIER) {
			await ensureInstanceActorRow(ctx.origin);
			const keys = await ctx.getActorKeyPairs(identifier);
			return new Application({
				id: ctx.getActorUri(identifier),
				preferredUsername: identifier,
				name: 'FediScrobble',
				summary: 'FediScrobble instance actor',
				url: new URL('/', ctx.origin),
				inbox: ctx.getInboxUri(identifier),
				endpoints: new Endpoints({
					sharedInbox: ctx.getInboxUri()
				}),
				publicKeys: keys.map((k) => k.cryptographicKey),
				assertionMethods: keys.map((k) => k.multikey)
			});
		}

		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;

		const keys = await ctx.getActorKeyPairs(identifier);
		const safeMastoUri = escapeHtml(row.account.mastodonActorUri);
		const rotationUrl = `${ctx.origin}/users/${encodeURIComponent(identifier)}/rotation`;
		const safeRotationUrl = escapeHtml(rotationUrl);
		const profileAttachments: PropertyValue[] = [
			new PropertyValue({
				name: 'Fediverse',
				value: `<a href="${safeMastoUri}" rel="me nofollow noopener noreferrer">${safeMastoUri}</a>`
			}),
			new PropertyValue({
				name: 'Current Rotation',
				value: `<a href="${safeRotationUrl}" rel="nofollow noopener noreferrer">${safeRotationUrl}</a>`
			})
		];
		if (row.actor.featuredItemJson) {
			try {
				const pin = JSON.parse(row.actor.featuredItemJson) as FeaturedPin;
				if (pin?.title) {
					const rawFeatured = pin.subtitle ? `${pin.title} — ${pin.subtitle}` : pin.title;
					profileAttachments.push(
						new PropertyValue({
							name: `Featured ${pin.type}`,
							value: escapeHtml(rawFeatured)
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

		let successorUrl: URL | undefined;
		if (row.actor.movedToUri) {
			try {
				successorUrl = new URL(row.actor.movedToUri);
			} catch {
				successorUrl = undefined;
			}
		}

		let iconImg: Image | undefined;
		if (row.actor.avatarUrl) {
			try {
				iconImg = new Image({ url: new URL(row.actor.avatarUrl) });
			} catch {
				iconImg = undefined;
			}
		}

		return new Person({
			id: ctx.getActorUri(identifier),
			preferredUsername: row.account.username,
			name: row.actor.displayName || row.account.username,
			summary: row.actor.summary || `FediScrobble profile for ${row.actor.handle}`,
			url: new URL(`/users/${encodeURIComponent(identifier)}`, ctx.origin),
			discoverable:
				row.account.defaultVisibility !== 'followers' &&
				!isHiddenFromDiscovery(row.account.prefsJson),
			manuallyApprovesFollowers: row.account.requireFollowApproval,
			inbox: ctx.getInboxUri(identifier),
			outbox: ctx.getOutboxUri(identifier),
			followers: ctx.getFollowersUri(identifier),
			following: ctx.getFollowingUri(identifier),
			featured: ctx.getFeaturedUri(identifier),
			aliases: alsoKnownAs.length > 0 ? alsoKnownAs : undefined,
			successor: successorUrl,
			attachments: profileAttachments,
			endpoints: new Endpoints({
				sharedInbox: ctx.getInboxUri()
			}),
			icon: iconImg,
			publicKeys: keys.map((k) => k.cryptographicKey),
			assertionMethods: keys.map((k) => k.multikey)
		});
	})
	.setKeyPairsDispatcher(async (ctx, identifier) => {
		const actorRow =
			identifier === INSTANCE_ACTOR_IDENTIFIER
				? await ensureInstanceActorRow(ctx.origin)
				: (await findLocalUserByUsername(identifier))?.actor;
		if (!actorRow) return [];

		if (
			actorRow.rsaPublicKeyJwk &&
			actorRow.rsaPrivateKeyJwk &&
			actorRow.ed25519PublicKeyJwk &&
			actorRow.ed25519PrivateKeyJwk
		) {
			const fingerprint = buildKeyPairFingerprint(
				actorRow.rsaPublicKeyJwk,
				actorRow.rsaPrivateKeyJwk,
				actorRow.ed25519PublicKeyJwk,
				actorRow.ed25519PrivateKeyJwk
			);
			const cached = keyPairCache.get(actorRow.id);
			if (cached && cached.fingerprint === fingerprint) {
				return cached.pairs;
			}

			const pairs: ActorKeyPairs = [
				{
					publicKey: await importJwk(JSON.parse(actorRow.rsaPublicKeyJwk) as JsonWebKey, 'public'),
					privateKey: await importJwk(
						JSON.parse(decryptSecret(actorRow.rsaPrivateKeyJwk)) as JsonWebKey,
						'private'
					)
				},
				{
					publicKey: await importJwk(
						JSON.parse(actorRow.ed25519PublicKeyJwk) as JsonWebKey,
						'public'
					),
					privateKey: await importJwk(
						JSON.parse(decryptSecret(actorRow.ed25519PrivateKeyJwk)) as JsonWebKey,
						'private'
					)
				}
			];
			setCachedActorKeyPairs(actorRow.id, fingerprint, pairs);
			return pairs;
		}

		let pending = keyGenInFlight.get(actorRow.id);
		if (!pending) {
			invalidateActorKeyPairCache(actorRow.id);
			pending = (async () => {
				const rsa = await generateCryptoKeyPair('RSASSA-PKCS1-v1_5');
				const ed25519 = await generateCryptoKeyPair('Ed25519');
				const rsaPublicKeyJwk = JSON.stringify(await exportJwk(rsa.publicKey));
				const rsaPrivateKeyJwk = encryptSecret(JSON.stringify(await exportJwk(rsa.privateKey)));
				const ed25519PublicKeyJwk = JSON.stringify(await exportJwk(ed25519.publicKey));
				const ed25519PrivateKeyJwk = encryptSecret(
					JSON.stringify(await exportJwk(ed25519.privateKey))
				);

				await db
					.update(actors)
					.set({
						rsaPublicKeyJwk,
						rsaPrivateKeyJwk,
						ed25519PublicKeyJwk,
						ed25519PrivateKeyJwk,
						updatedAt: new Date()
					})
					.where(eq(actors.id, actorRow.id));

				const pairs: ActorKeyPairs = [rsa, ed25519];
				const fingerprint = buildKeyPairFingerprint(
					rsaPublicKeyJwk,
					rsaPrivateKeyJwk,
					ed25519PublicKeyJwk,
					ed25519PrivateKeyJwk
				);
				setCachedActorKeyPairs(actorRow.id, fingerprint, pairs);
				return pairs;
			})().finally(() => {
				keyGenInFlight.delete(actorRow.id);
			});
			keyGenInFlight.set(actorRow.id, pending);
		}
		return pending;
	});

type ActorKeyPairs = Array<{ publicKey: CryptoKey; privateKey: CryptoKey }>;

interface CachedActorKeyPairs {
	fingerprint: string;
	pairs: ActorKeyPairs;
}

const MAX_KEY_PAIR_CACHE_SIZE = 500;
const keyPairCache = new Map<string, CachedActorKeyPairs>();
const keyGenInFlight = new Map<string, Promise<ActorKeyPairs>>();

function buildKeyPairFingerprint(
	rsaPublicKeyJwk: string,
	rsaPrivateKeyJwk: string,
	ed25519PublicKeyJwk: string,
	ed25519PrivateKeyJwk: string
): string {
	return `${rsaPublicKeyJwk}\0${rsaPrivateKeyJwk}\0${ed25519PublicKeyJwk}\0${ed25519PrivateKeyJwk}`;
}

function setCachedActorKeyPairs(actorId: string, fingerprint: string, pairs: ActorKeyPairs): void {
	if (keyPairCache.has(actorId)) {
		keyPairCache.delete(actorId);
	} else if (keyPairCache.size >= MAX_KEY_PAIR_CACHE_SIZE) {
		const oldestKey = keyPairCache.keys().next().value;
		if (oldestKey !== undefined) {
			keyPairCache.delete(oldestKey);
		}
	}
	keyPairCache.set(actorId, { fingerprint, pairs });
}

export function invalidateActorKeyPairCache(actorId?: string): void {
	if (actorId === undefined) {
		keyPairCache.clear();
		return;
	}
	keyPairCache.delete(actorId);
}

federation.setObjectDispatcher(
	Listen,
	'/users/{identifier}/listens/{id}',
	async (ctx, { identifier, id }) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;

		const [play] = await db
			.select({
				scrobble: scrobbles,
				releaseMbid: releases.mbid
			})
			.from(scrobbles)
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(eq(scrobbles.id, id), eq(scrobbles.actorId, row.actor.id)))
			.limit(1);

		if (
			!play ||
			(play.scrobble.visibility !== 'public' && play.scrobble.visibility !== 'unlisted')
		) {
			return null;
		}

		return buildListenActivity(ctx.origin, row.account.username, {
			scrobbleId: play.scrobble.id,
			actorId: row.actor.id,
			trackName: play.scrobble.trackName,
			artistName: play.scrobble.artistName,
			albumName: play.scrobble.albumName,
			durationMs: play.scrobble.durationMs,
			releaseMbid: play.releaseMbid ?? null,
			recordingMbid: play.scrobble.recordingMbid ?? null,
			visibility: play.scrobble.visibility,
			listenedAt: play.scrobble.listenedAt
		});
	}
);

federation.setObjectDispatcher(
	Note,
	'/users/{identifier}/notes/{id}',
	async (ctx, { identifier, id }) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;

		if (id === 'featured') {
			return buildFeaturedPinNote(ctx.origin, identifier, row.actor);
		}

		const [noteRow] = await db
			.select()
			.from(apNotes)
			.where(and(eq(apNotes.id, id), eq(apNotes.actorId, row.actor.id)))
			.limit(1);

		if (!noteRow || (noteRow.visibility !== 'public' && noteRow.visibility !== 'unlisted')) {
			return null;
		}

		const followersUri = ctx.getFollowersUri(identifier);
		const attachments: Image[] = [];
		if (noteRow.attachmentUrl) {
			try {
				attachments.push(
					new Image({
						url: new URL(noteRow.attachmentUrl),
						mediaType: noteRow.attachmentMediaType || 'image/png',
						name: noteRow.attachmentAlt || undefined
					})
				);
			} catch {
				// ignore malformed stored URL
			}
		}

		return new Note({
			id: new URL(
				`/users/${encodeURIComponent(identifier)}/notes/${encodeURIComponent(noteRow.id)}`,
				ctx.origin
			),
			attribution: ctx.getActorUri(identifier),
			content: noteRow.contentHtml,
			attachments,
			published: Temporal.Instant.fromEpochMilliseconds(noteRow.publishedAt.getTime()),
			to: noteRow.visibility === 'public' ? PUBLIC_COLLECTION : followersUri,
			ccs: noteRow.visibility === 'public' ? [followersUri] : [PUBLIC_COLLECTION]
		});
	}
);

async function getAcceptedFollowerRecipients(actorId: string): Promise<Recipient[]> {
	const followerRows = await db
		.select({ follower: actors })
		.from(apFollows)
		.innerJoin(actors, eq(apFollows.followerActorId, actors.id))
		.where(
			and(
				eq(apFollows.targetActorId, actorId),
				eq(apFollows.state, 'accepted'),
				isNotNull(actors.inboxUri)
			)
		);

	return followerRows.map((r) => ({
		id: new URL(r.follower.uri),
		inboxId: r.follower.inboxUri ? new URL(r.follower.inboxUri) : null,
		endpoints: r.follower.sharedInboxUri
			? { sharedInbox: new URL(r.follower.sharedInboxUri) }
			: null
	}));
}

function isSocialGraphLocked(account: {
	requireFollowApproval: boolean;
	defaultVisibility: string;
}): boolean {
	return Boolean(account.requireFollowApproval) || account.defaultVisibility === 'followers';
}

federation
	.setFollowersDispatcher('/users/{identifier}/followers', async (_ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;
		if (isSocialGraphLocked(row.account)) {
			return { items: [] };
		}

		return { items: await getAcceptedFollowerRecipients(row.actor.id) };
	})
	.setCounter(async (_ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return 0;
		const [res] = await db
			.select({ c: sql<number>`count(*)` })
			.from(apFollows)
			.innerJoin(actors, eq(apFollows.followerActorId, actors.id))
			.where(
				and(
					eq(apFollows.targetActorId, row.actor.id),
					eq(apFollows.state, 'accepted'),
					isNotNull(actors.inboxUri)
				)
			);
		return Number(res?.c ?? 0);
	});

federation
	.setFollowingDispatcher('/users/{identifier}/following', async (_ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;
		if (isSocialGraphLocked(row.account)) {
			return { items: [] };
		}

		const followingRows = await db
			.select({ uri: actors.uri })
			.from(apFollows)
			.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
			.where(
				and(
					eq(apFollows.followerActorId, row.actor.id),
					eq(apFollows.state, 'accepted'),
					sql`${actors.uri} LIKE 'http%'`
				)
			);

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
			.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
			.where(
				and(
					eq(apFollows.followerActorId, row.actor.id),
					eq(apFollows.state, 'accepted'),
					sql`${actors.uri} LIKE 'http%'`
				)
			);
		return Number(res?.c ?? 0);
	});

federation.setFeaturedDispatcher('/users/{identifier}/featured', async (ctx, identifier) => {
	const row = await findLocalUserByUsername(identifier);
	if (!row) return null;
	const note = buildFeaturedPinNote(ctx.origin, identifier, row.actor);
	return { items: note ? [note] : [] };
});

const OUTBOX_PAGE_SIZE = 20;

function parseOutboxCursor(
	cursor: string | null
): { epochMs: number; kind: 'listen' | 'note'; id: string } | null {
	if (!cursor || cursor === 'start') return null;
	const parts = cursor.split(':');
	if (parts.length < 3) return null;
	const epochMs = Number.parseInt(parts[0], 10);
	const kind = parts[1];
	const id = parts.slice(2).join(':');
	if (!Number.isFinite(epochMs) || (kind !== 'listen' && kind !== 'note') || !id) return null;
	return { epochMs, kind, id };
}

function buildPublicNoteObject(
	origin: string,
	identifier: string,
	noteRow: typeof apNotes.$inferSelect
): Create {
	const actorUri = new URL(`/users/${encodeURIComponent(identifier)}`, origin);
	const followersUri = new URL(`/users/${encodeURIComponent(identifier)}/followers`, origin);
	const noteId = new URL(
		`/users/${encodeURIComponent(identifier)}/notes/${encodeURIComponent(noteRow.id)}`,
		origin
	);
	const attachments: Image[] = [];
	if (noteRow.attachmentUrl) {
		try {
			attachments.push(
				new Image({
					url: new URL(noteRow.attachmentUrl),
					mediaType: noteRow.attachmentMediaType || 'image/png',
					name: noteRow.attachmentAlt || undefined
				})
			);
		} catch {
			// ignore malformed stored URL
		}
	}
	const published = Temporal.Instant.fromEpochMilliseconds(noteRow.publishedAt.getTime());
	const note = new Note({
		id: noteId,
		attribution: actorUri,
		content: noteRow.contentHtml,
		attachments,
		published,
		to: PUBLIC_COLLECTION,
		ccs: [followersUri]
	});
	return new Create({
		id: new URL(`${noteId.href}/activity`),
		actor: actorUri,
		object: note,
		published,
		to: PUBLIC_COLLECTION,
		ccs: [followersUri]
	});
}

federation
	.setOutboxDispatcher('/users/{identifier}/outbox', async (ctx, identifier, cursor) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return null;
		if (cursor === null) return null;

		const parsedCursor = parseOutboxCursor(cursor);
		const scrobbleWhere = parsedCursor
			? and(
					eq(scrobbles.actorId, row.actor.id),
					eq(scrobbles.visibility, 'public'),
					or(
						lt(scrobbles.listenedAt, new Date(parsedCursor.epochMs)),
						and(
							eq(scrobbles.listenedAt, new Date(parsedCursor.epochMs)),
							parsedCursor.kind === 'listen' ? lt(scrobbles.id, parsedCursor.id) : sql`1 = 1`
						)
					)
				)
			: and(eq(scrobbles.actorId, row.actor.id), eq(scrobbles.visibility, 'public'));

		const noteWhere = parsedCursor
			? and(
					eq(apNotes.actorId, row.actor.id),
					eq(apNotes.visibility, 'public'),
					or(
						lt(apNotes.publishedAt, new Date(parsedCursor.epochMs)),
						and(
							eq(apNotes.publishedAt, new Date(parsedCursor.epochMs)),
							parsedCursor.kind === 'note' ? lt(apNotes.id, parsedCursor.id) : sql`0 = 1`
						)
					)
				)
			: and(eq(apNotes.actorId, row.actor.id), eq(apNotes.visibility, 'public'));

		const [publicScrobbles, publicNotes] = await Promise.all([
			db
				.select({
					scrobble: scrobbles,
					mbid: releases.mbid
				})
				.from(scrobbles)
				.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(scrobbleWhere)
				.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
				.limit(OUTBOX_PAGE_SIZE + 1),
			db
				.select()
				.from(apNotes)
				.where(noteWhere)
				.orderBy(desc(apNotes.publishedAt), desc(apNotes.id))
				.limit(OUTBOX_PAGE_SIZE + 1)
		]);

		type Entry =
			| {
					epochMs: number;
					kind: 'note';
					id: string;
					activity: Create;
			  }
			| {
					epochMs: number;
					kind: 'listen';
					id: string;
					activity: Listen;
			  };

		const merged: Entry[] = [
			...publicNotes.map((noteRow) => ({
				epochMs: noteRow.publishedAt.getTime(),
				kind: 'note' as const,
				id: noteRow.id,
				activity: buildPublicNoteObject(ctx.origin, identifier, noteRow)
			})),
			...publicScrobbles.map(({ scrobble, mbid }) => ({
				epochMs: scrobble.listenedAt.getTime(),
				kind: 'listen' as const,
				id: scrobble.id,
				activity: buildListenActivity(ctx.origin, identifier, {
					scrobbleId: scrobble.id,
					actorId: row.actor.id,
					trackName: scrobble.trackName,
					artistName: scrobble.artistName,
					albumName: scrobble.albumName,
					durationMs: scrobble.durationMs,
					releaseMbid: mbid ?? null,
					recordingMbid: scrobble.recordingMbid ?? null,
					visibility: 'public',
					listenedAt: scrobble.listenedAt
				})
			}))
		];

		merged.sort((a, b) => {
			if (b.epochMs !== a.epochMs) return b.epochMs - a.epochMs;
			if (a.kind !== b.kind) return a.kind === 'note' ? -1 : 1;
			return b.id.localeCompare(a.id);
		});

		const hasMore = merged.length > OUTBOX_PAGE_SIZE;
		const page = hasMore ? merged.slice(0, OUTBOX_PAGE_SIZE) : merged;
		const last = page[page.length - 1];
		const nextCursor = hasMore && last ? `${last.epochMs}:${last.kind}:${last.id}` : null;

		return {
			items: page.map((e) => e.activity),
			nextCursor
		};
	})
	.setFirstCursor(() => 'start')
	.setCounter(async (_ctx, identifier) => {
		const row = await findLocalUserByUsername(identifier);
		if (!row) return 0;
		const [[scrobbleCount], [noteCount]] = await Promise.all([
			db
				.select({ c: sql<number>`count(*)` })
				.from(scrobbles)
				.where(and(eq(scrobbles.actorId, row.actor.id), eq(scrobbles.visibility, 'public'))),
			db
				.select({ c: sql<number>`count(*)` })
				.from(apNotes)
				.where(and(eq(apNotes.actorId, row.actor.id), eq(apNotes.visibility, 'public')))
		]);
		return Number(scrobbleCount?.c ?? 0) + Number(noteCount?.c ?? 0);
	});

federation
	.setInboxListeners('/users/{identifier}/inbox', '/inbox')
	.setSharedKeyDispatcher(() => ({ identifier: INSTANCE_ACTOR_IDENTIFIER }))
	.on(Follow, async (ctx, follow) => {
		if (!follow.id || !follow.objectId) return;
		const parsedTarget = ctx.parseUri(follow.objectId);
		if (parsedTarget?.type !== 'actor') return;

		const localTarget = await findLocalUserByUsername(parsedTarget.identifier);
		if (!localTarget) return;

		const follower = await follow.getActor(ctx);
		if (!follower || !isActor(follower)) return;

		if (localTarget.actor.movedToUri) {
			await ctx.sendActivity(
				{ identifier: localTarget.account.username },
				follower,
				new Reject({
					id: new URL(
						`/users/${encodeURIComponent(localTarget.account.username)}/rejects/${crypto.randomUUID()}`,
						ctx.origin
					),
					actor: ctx.getActorUri(localTarget.account.username),
					to: follower.id,
					object: follow
				})
			);
			return;
		}

		const storedFollower = await upsertRemoteActor(follower);
		if (!storedFollower) return;

		const [existingFollow] = await db
			.select({ state: apFollows.state })
			.from(apFollows)
			.where(
				and(
					eq(apFollows.followerActorId, storedFollower.id),
					eq(apFollows.targetActorId, localTarget.actor.id)
				)
			)
			.limit(1);

		const requiresApproval =
			localTarget.account.requireFollowApproval && existingFollow?.state !== 'accepted';

		if (requiresApproval) {
			await db
				.insert(apFollows)
				.values({
					followerActorId: storedFollower.id,
					targetActorId: localTarget.actor.id,
					state: 'pending'
				})
				.onConflictDoNothing({
					target: [apFollows.followerActorId, apFollows.targetActorId]
				});
			return;
		}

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
		if (!accept.actorId) return;

		// 1. Handle URI-reference Accept(Follow) matched directly via stored followActivityUri
		if (accept.objectId) {
			const [pendingByUri] = await db
				.select({
					id: apFollows.id,
					targetActorId: apFollows.targetActorId,
					targetUri: actors.uri
				})
				.from(apFollows)
				.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
				.where(eq(apFollows.followActivityUri, accept.objectId.href))
				.limit(1);

			if (pendingByUri && pendingByUri.targetUri === accept.actorId.href) {
				await db
					.update(apFollows)
					.set({ state: 'accepted' })
					.where(eq(apFollows.id, pendingByUri.id));
				if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
					void accept
						.getActor(ctx)
						.then((remoteActor) => {
							if (remoteActor && isActor(remoteActor) && remoteActor.outboxId) {
								return backfillRemoteActorOutbox(
									pendingByUri.targetActorId,
									remoteActor.outboxId.href,
									20
								);
							}
							return 0;
						})
						.catch(() => {});
				}
				return;
			}
		}

		const obj = await accept.getObject(ctx);
		if (!(obj instanceof Follow) || !obj.actorId || !obj.objectId) return;

		// 2. Handle Music Relay Accept(Follow(object: PUBLIC_COLLECTION or relayActor))
		const [relay] = await db
			.select({ id: relaySubscriptions.id })
			.from(relaySubscriptions)
			.where(eq(relaySubscriptions.relayUri, accept.actorId.href))
			.limit(1);
		if (
			relay &&
			(obj.objectId.href === PUBLIC_COLLECTION.href || obj.objectId.href === accept.actorId.href)
		) {
			await db
				.update(relaySubscriptions)
				.set({ state: 'accepted', enabled: true })
				.where(eq(relaySubscriptions.id, relay.id));
			return;
		}

		// 3. Guard against third-party forged Accept(Follow)
		if (accept.actorId.href !== obj.objectId.href) return;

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
		if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
			void accept
				.getActor(ctx)
				.then((remoteActor) => {
					if (remoteActor && isActor(remoteActor) && remoteActor.outboxId) {
						return backfillRemoteActorOutbox(target.id, remoteActor.outboxId.href, 20);
					}
					return 0;
				})
				.catch(() => {});
		}
	})
	.on(Undo, async (ctx, undo) => {
		if (!undo.actorId) return;
		const obj = await undo.getObject(ctx);

		if (obj instanceof Listen) {
			if (obj.actorId && obj.actorId.href !== undo.actorId.href) return;
			const listenId = obj.id?.href ?? undo.objectId?.href;
			if (listenId) {
				try {
					if (new URL(listenId).origin === undo.actorId.origin) {
						const sendingActor = await findRemoteActorByUri(undo.actorId.href);
						if (!sendingActor) return;
						await db
							.delete(scrobbles)
							.where(
								and(eq(scrobbles.apActivityUri, listenId), eq(scrobbles.actorId, sendingActor.id))
							);
					}
				} catch {
					// ignore malformed URI
				}
			}
			return;
		}

		if (!(obj instanceof Follow) || !obj.actorId || !obj.objectId) return;
		// Guard against third-party forged Undo(Follow)
		if (undo.actorId.href !== obj.actorId.href) return;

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
	.on(Delete, async (_ctx, del) => {
		if (!del.actorId || !del.objectId) return;
		// Remote actor self-deletion (GDPR / Fediverse account removal)
		if (del.actorId.href === del.objectId.href) {
			await db
				.delete(actors)
				.where(and(eq(actors.uri, del.objectId.href), eq(actors.isLocal, false)));
			return;
		}
		// Remote Listen deletion (verify same origin and actor ownership)
		if (del.objectId.origin === del.actorId.origin) {
			const sendingActor = await findRemoteActorByUri(del.actorId.href);
			if (!sendingActor) return;
			await db
				.delete(scrobbles)
				.where(
					and(
						eq(scrobbles.apActivityUri, del.objectId.href),
						eq(scrobbles.actorId, sendingActor.id)
					)
				);
		}
	})
	.on(Update, async (ctx, update) => {
		if (!update.actorId) return;
		const obj = await update.getObject(ctx);
		if (obj && isActor(obj) && obj.id && obj.id.href === update.actorId.href) {
			await upsertRemoteActor(obj);
			return;
		}
		if (
			obj instanceof Listen &&
			obj.id &&
			obj.actorId &&
			obj.id.origin === update.actorId.origin &&
			obj.actorId.href === update.actorId.href
		) {
			const audio = await obj.getObject(ctx);
			if (!(audio instanceof Audio)) return;
			const [remoteActorRow] = await db
				.select({ id: actors.id, isLocal: actors.isLocal })
				.from(actors)
				.where(eq(actors.uri, update.actorId.href))
				.limit(1);
			if (!remoteActorRow || remoteActorRow.isLocal) return;
			const [existing] = await db
				.select({ id: scrobbles.id })
				.from(scrobbles)
				.where(
					and(eq(scrobbles.apActivityUri, obj.id.href), eq(scrobbles.actorId, remoteActorRow.id))
				)
				.limit(1);
			if (!existing) return;
			const parsed = await parseIncomingListen(obj, audio);
			if (!parsed.trackName || !parsed.artistName) return;
			updateScrobbleMetadata(remoteActorRow.id, existing.id, {
				trackName: parsed.trackName,
				artistName: parsed.artistName,
				albumName: parsed.albumName,
				recordingMbid: sanitizeUuid(parsed.recordingMbid),
				releaseMbid: sanitizeUuid(parsed.releaseMbid)
			});
		}
	})
	.on(Listen, async (ctx, listen) => {
		await ingestRemoteListenActivity(ctx, listen, { fromRelay: false });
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
			await ingestRemoteListenActivity(ctx, verifiedObj, { fromRelay: true });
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
		openRegistrations: getAllowedInstances().length === 0
	};
});

export async function emitDeleteForScrobble(params: {
	actorId: string;
	apActivityUri: string;
	visibility: string;
}): Promise<void> {
	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION === '1') return;
	if (!params.apActivityUri || !/^https?:\/\//i.test(params.apActivityUri)) return;

	const [localRow] = await db
		.select({ username: localAccounts.username })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, params.actorId))
		.limit(1);
	if (!localRow) return;

	try {
		const origin = getPublicOrigin();
		const ctx = federation.createContext(new URL(origin), undefined);
		const deleteActivity = new Delete({
			id: new URL(
				`/users/${encodeURIComponent(localRow.username)}/deletes/${crypto.randomUUID()}`,
				origin
			),
			actor: ctx.getActorUri(localRow.username),
			object: new URL(params.apActivityUri),
			to:
				params.visibility === 'public' ? PUBLIC_COLLECTION : ctx.getFollowersUri(localRow.username),
			ccs: params.visibility === 'public' ? [ctx.getFollowersUri(localRow.username)] : []
		});

		const followers = await getAcceptedFollowerRecipients(params.actorId);
		if (followers.length > 0) {
			await ctx.sendActivity({ identifier: localRow.username }, followers, deleteActivity, {
				preferSharedInbox: true
			});
		}

		if (params.visibility === 'public') {
			const relays = await db
				.select()
				.from(relaySubscriptions)
				.where(eq(relaySubscriptions.enabled, true));
			if (relays.length > 0) {
				const relayRecipients: Recipient[] = relays.map((r) => ({
					id: new URL(r.relayUri),
					inboxId: new URL(r.inboxUri)
				}));
				await ctx.sendActivity({ identifier: localRow.username }, relayRecipients, deleteActivity);
			}
		}
	} catch {
		// Best-effort outbound Delete delivery
	}
}

export async function broadcastActorUpdate(username: string): Promise<void> {
	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION === '1') return;
	try {
		const origin = getPublicOrigin();
		const ctx = federation.createContext(new URL(origin), undefined);
		const updateActivity = new Update({
			id: new URL(`/users/${encodeURIComponent(username)}/updates/${crypto.randomUUID()}`, origin),
			actor: ctx.getActorUri(username),
			object: ctx.getActorUri(username),
			to: PUBLIC_COLLECTION,
			ccs: [ctx.getFollowersUri(username)],
			published: Temporal.Instant.fromEpochMilliseconds(Date.now())
		});
		const [localRow] = await db
			.select({ actorId: localAccounts.actorId })
			.from(localAccounts)
			.where(eq(localAccounts.username, username))
			.limit(1);
		if (!localRow) return;
		const followers = await getAcceptedFollowerRecipients(localRow.actorId);
		if (followers.length === 0) return;
		await ctx.sendActivity({ identifier: username }, followers, updateActivity, {
			preferSharedInbox: true
		});
	} catch {
		// Best-effort actor Update delivery
	}
}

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

	const followers = await getAcceptedFollowerRecipients(payload.actorId);
	if (followers.length > 0) {
		await ctx.sendActivity({ identifier: localRow.username }, followers, activity, {
			preferSharedInbox: true
		});
	}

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

export async function emitListensForScrobblesBatch(
	payloads: FederatedScrobblePayload[]
): Promise<Array<{ scrobbleId: string; apActivityUri: string | null }>> {
	if (payloads.length === 0) return [];

	const actorIds = [...new Set(payloads.map((p) => p.actorId))];
	const accountRows = await db
		.select({ actorId: localAccounts.actorId, username: localAccounts.username })
		.from(localAccounts)
		.where(
			actorIds.length === 1
				? eq(localAccounts.actorId, actorIds[0])
				: inArray(localAccounts.actorId, actorIds)
		);
	const usernameByActorId = new Map(accountRows.map((r) => [r.actorId, r.username]));
	if (usernameByActorId.size === 0) {
		return payloads.map((p) => ({ scrobbleId: p.scrobbleId, apActivityUri: null }));
	}

	const hasPublic = payloads.some((p) => p.visibility === 'public');
	let relayRecipients: Recipient[] = [];
	if (hasPublic) {
		const relays = await db
			.select()
			.from(relaySubscriptions)
			.where(eq(relaySubscriptions.enabled, true));
		relayRecipients = relays.map((r) => ({
			id: new URL(r.relayUri),
			inboxId: new URL(r.inboxUri)
		}));
	}

	const validActorIds = [...usernameByActorId.keys()];
	const followerRows = await db
		.select({
			targetActorId: apFollows.targetActorId,
			follower: actors
		})
		.from(apFollows)
		.innerJoin(actors, eq(apFollows.followerActorId, actors.id))
		.where(
			and(
				validActorIds.length === 1
					? eq(apFollows.targetActorId, validActorIds[0])
					: inArray(apFollows.targetActorId, validActorIds),
				eq(apFollows.state, 'accepted'),
				isNotNull(actors.inboxUri)
			)
		);
	const followersByActorId = new Map<string, Recipient[]>();
	for (const fr of followerRows) {
		const list = followersByActorId.get(fr.targetActorId) ?? [];
		list.push({
			id: new URL(fr.follower.uri),
			inboxId: fr.follower.inboxUri ? new URL(fr.follower.inboxUri) : null,
			endpoints: fr.follower.sharedInboxUri
				? { sharedInbox: new URL(fr.follower.sharedInboxUri) }
				: null
		});
		followersByActorId.set(fr.targetActorId, list);
	}

	const origin = getPublicOrigin();
	const ctx = federation.createContext(new URL(origin), undefined);
	const results: Array<{ scrobbleId: string; apActivityUri: string | null }> = [];

	for (const payload of payloads) {
		const username = usernameByActorId.get(payload.actorId);
		if (!username) {
			results.push({ scrobbleId: payload.scrobbleId, apActivityUri: null });
			continue;
		}

		try {
			const activity = buildListenActivity(origin, username, payload);
			const followers = followersByActorId.get(payload.actorId) ?? [];
			if (followers.length > 0) {
				await ctx.sendActivity({ identifier: username }, followers, activity, {
					preferSharedInbox: true
				});
			}

			if (payload.visibility === 'public' && relayRecipients.length > 0) {
				await ctx.sendActivity({ identifier: username }, relayRecipients, activity);
			}

			results.push({
				scrobbleId: payload.scrobbleId,
				apActivityUri: activity.id?.href ?? null
			});
		} catch (err) {
			console.error(`[federation] failed to emit Listen for scrobble ${payload.scrobbleId}:`, err);
			results.push({ scrobbleId: payload.scrobbleId, apActivityUri: null });
		}

		// Yield between serialized sendActivity calls so concurrent HTTP requests aren't starved
		await new Promise<void>((resolve) => setImmediate(resolve));
	}

	return results;
}

registerScrobbleFederationHook(emitListenForScrobble, emitListensForScrobblesBatch);

export async function emitUpdateForScrobble(payload: FederatedScrobblePayload): Promise<void> {
	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION === '1') return;

	const [localRow] = await db
		.select({ username: localAccounts.username })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, payload.actorId))
		.limit(1);
	if (!localRow) return;

	try {
		const origin = getPublicOrigin();
		const ctx = federation.createContext(new URL(origin), undefined);
		const listenActivity = buildListenActivity(origin, localRow.username, payload);
		const updateActivity = new Update({
			id: new URL(
				`/users/${encodeURIComponent(localRow.username)}/updates/${encodeURIComponent(payload.scrobbleId)}`,
				origin
			),
			actor: ctx.getActorUri(localRow.username),
			object: listenActivity,
			to:
				payload.visibility === 'public'
					? PUBLIC_COLLECTION
					: ctx.getFollowersUri(localRow.username),
			ccs: payload.visibility === 'public' ? [ctx.getFollowersUri(localRow.username)] : [],
			published: Temporal.Instant.fromEpochMilliseconds(Date.now())
		});

		const followers = await getAcceptedFollowerRecipients(payload.actorId);
		if (followers.length > 0) {
			await ctx.sendActivity({ identifier: localRow.username }, followers, updateActivity, {
				preferSharedInbox: true
			});
		}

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
				await ctx.sendActivity({ identifier: localRow.username }, relayRecipients, updateActivity);
			}
		}
	} catch {
		// Best-effort outbound Update delivery
	}
}

registerScrobbleEditFederationHook(emitUpdateForScrobble);
registerScrobbleDeleteFederationHook(async (params) => {
	if (!params.apActivityUri) return;
	await emitDeleteForScrobble({
		actorId: params.actorId,
		apActivityUri: params.apActivityUri,
		visibility: params.visibility
	});
});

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
			const [existingLocalFollow] = await db
				.select({ state: apFollows.state })
				.from(apFollows)
				.where(
					and(
						eq(apFollows.followerActorId, localActorId),
						eq(apFollows.targetActorId, targetLocal.actor.id)
					)
				)
				.limit(1);

			if (existingLocalFollow?.state === 'accepted') {
				return { targetHandle: targetLocal.actor.handle, state: 'accepted' };
			}

			const nextState = targetLocal.account.requireFollowApproval ? 'pending' : 'accepted';
			await db
				.insert(apFollows)
				.values({
					followerActorId: localActorId,
					targetActorId: targetLocal.actor.id,
					state: nextState
				})
				.onConflictDoUpdate({
					target: [apFollows.followerActorId, apFollows.targetActorId],
					set: { state: nextState }
				});
			return { targetHandle: targetLocal.actor.handle, state: nextState };
		}
	}

	const ctx = federation.createContext(new URL(origin), undefined);
	const lookupArg = isDirectUrl
		? assertPublicHttpUrl(trimmed, 'actor URL').href
		: trimmed.startsWith('@')
			? trimmed
			: `@${trimmed}`;

	const documentLoader = await getOptionalSignedDocumentLoader(ctx, localUsername);
	const remoteObj = documentLoader
		? await ctx.lookupObject(lookupArg, { documentLoader })
		: await ctx.lookupObject(lookupArg);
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

	const followActivityId = new URL(
		`/users/${encodeURIComponent(localUsername)}/follows/${crypto.randomUUID()}`,
		origin
	);

	await db
		.insert(apFollows)
		.values({
			followerActorId: localActorId,
			targetActorId: storedTarget.id,
			state: 'pending',
			followActivityUri: followActivityId.href
		})
		.onConflictDoUpdate({
			target: [apFollows.followerActorId, apFollows.targetActorId],
			set: { followActivityUri: followActivityId.href }
		});

	const followActivity = new Follow({
		id: followActivityId,
		actor: ctx.getActorUri(localUsername),
		object: remoteObj.id,
		to: remoteObj.id
	});

	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
		await ctx.sendActivity({ identifier: localUsername }, remoteObj, followActivity);
	}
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

async function resolveFollowerDecision(params: {
	ownerActorId: string;
	ownerUsername: string;
	followId: string;
	decision: 'accept' | 'reject';
}): Promise<boolean> {
	const { ownerActorId, ownerUsername, followId, decision } = params;
	const [row] = await db
		.select({
			followId: apFollows.id,
			state: apFollows.state,
			follower: actors
		})
		.from(apFollows)
		.innerJoin(actors, eq(apFollows.followerActorId, actors.id))
		.where(and(eq(apFollows.id, followId), eq(apFollows.targetActorId, ownerActorId)))
		.limit(1);

	if (!row) return false;

	if (decision === 'accept') {
		await db
			.update(apFollows)
			.set({ state: 'accepted' })
			.where(and(eq(apFollows.id, followId), eq(apFollows.targetActorId, ownerActorId)));
	} else {
		await db
			.delete(apFollows)
			.where(and(eq(apFollows.id, followId), eq(apFollows.targetActorId, ownerActorId)));
	}

	const shouldSend = decision === 'reject' || row.state !== 'accepted';
	if (
		shouldSend &&
		!row.follower.isLocal &&
		row.follower.inboxUri &&
		process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1'
	) {
		try {
			const origin = getPublicOrigin();
			const ctx = federation.createContext(new URL(origin), undefined);
			const followerUri = new URL(row.follower.uri);
			const recipient: Recipient = {
				id: followerUri,
				inboxId: new URL(row.follower.inboxUri),
				endpoints: row.follower.sharedInboxUri
					? { sharedInbox: new URL(row.follower.sharedInboxUri) }
					: null
			};
			const ActivityClass = decision === 'accept' ? Accept : Reject;
			const activitySegment = decision === 'accept' ? 'accepts' : 'rejects';
			await ctx.sendActivity(
				{ identifier: ownerUsername },
				recipient,
				new ActivityClass({
					id: new URL(
						`/users/${encodeURIComponent(ownerUsername)}/${activitySegment}/${crypto.randomUUID()}`,
						origin
					),
					actor: ctx.getActorUri(ownerUsername),
					to: followerUri,
					object: new Follow({
						actor: followerUri,
						object: ctx.getActorUri(ownerUsername)
					})
				})
			);
		} catch {
			// Best-effort Accept/Reject delivery
		}
	}

	return true;
}

export async function approveFollowerRequest(
	ownerActorId: string,
	ownerUsername: string,
	followId: string
): Promise<{ status: 'accepted' | 'not_found' }> {
	const found = await resolveFollowerDecision({
		ownerActorId,
		ownerUsername,
		followId,
		decision: 'accept'
	});
	return { status: found ? 'accepted' : 'not_found' };
}

export async function rejectOrRemoveFollower(
	ownerActorId: string,
	ownerUsername: string,
	followId: string
): Promise<{ status: 'removed' | 'not_found' }> {
	const found = await resolveFollowerDecision({
		ownerActorId,
		ownerUsername,
		followId,
		decision: 'reject'
	});
	return { status: found ? 'removed' : 'not_found' };
}

export async function subscribeMusicRelay(
	_localUsername: string,
	rawRelayUri: string
): Promise<{ relayUri: string; inboxUri: string }> {
	const parsed = assertPublicHttpUrl(rawRelayUri, 'relay URL');

	const origin = getPublicOrigin();
	await ensureInstanceActorRow(origin);
	const ctx = federation.createContext(new URL(origin), undefined);
	const documentLoader = await getOptionalSignedDocumentLoader(ctx, INSTANCE_ACTOR_IDENTIFIER);
	const relayObj = documentLoader
		? await ctx.lookupObject(parsed, { documentLoader })
		: await ctx.lookupObject(parsed);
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
			state: 'pending',
			enabled: true
		})
		.onConflictDoUpdate({
			target: relaySubscriptions.relayUri,
			set: { inboxUri, state: 'pending', enabled: true }
		});

	const followRelay = new Follow({
		id: new URL(
			`/users/${encodeURIComponent(INSTANCE_ACTOR_IDENTIFIER)}/relays/${crypto.randomUUID()}`,
			origin
		),
		actor: ctx.getActorUri(INSTANCE_ACTOR_IDENTIFIER),
		object: PUBLIC_COLLECTION,
		to: relayObj.id
	});

	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
		await ctx.sendActivity({ identifier: INSTANCE_ACTOR_IDENTIFIER }, relayObj, followRelay);
	}
	return { relayUri: relayObj.id.href, inboxUri };
}

export async function unsubscribeMusicRelay(
	_localUsername: string,
	relayId: string
): Promise<void> {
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
			await ensureInstanceActorRow(origin);
			const ctx = federation.createContext(new URL(origin), undefined);
			const relayUri = new URL(relay.relayUri);
			const recipient: Recipient = {
				id: relayUri,
				inboxId: new URL(relay.inboxUri)
			};
			const undoActivity = new Undo({
				id: new URL(
					`/users/${encodeURIComponent(INSTANCE_ACTOR_IDENTIFIER)}/relays/undo-${crypto.randomUUID()}`,
					origin
				),
				actor: ctx.getActorUri(INSTANCE_ACTOR_IDENTIFIER),
				to: relayUri,
				object: new Follow({
					actor: ctx.getActorUri(INSTANCE_ACTOR_IDENTIFIER),
					object: PUBLIC_COLLECTION
				})
			});
			await ctx.sendActivity({ identifier: INSTANCE_ACTOR_IDENTIFIER }, recipient, undoActivity);
		} catch {
			// Best-effort Undo delivery
		}
	}
}

async function publishPublicNote(params: {
	origin: string;
	actorId?: string | null;
	username: string;
	contentHtml: string;
	attachment?: {
		url: URL;
		mediaType: string;
		alt: string;
	} | null;
}): Promise<string> {
	const ctx = federation.createContext(new URL(params.origin), undefined);
	const followersUri = ctx.getFollowersUri(params.username);
	const noteUuid = crypto.randomUUID();
	const noteId = new URL(
		`/users/${encodeURIComponent(params.username)}/notes/${noteUuid}`,
		params.origin
	);
	const createId = new URL(`${noteId.href}/activity`);
	const publishedDate = new Date();
	const published = Temporal.Instant.fromEpochMilliseconds(publishedDate.getTime());

	const attachments: Image[] = params.attachment
		? [
				new Image({
					url: params.attachment.url,
					mediaType: params.attachment.mediaType,
					name: params.attachment.alt
				})
			]
		: [];

	if (params.actorId) {
		await db.insert(apNotes).values({
			id: noteUuid,
			actorId: params.actorId,
			contentHtml: params.contentHtml,
			attachmentUrl: params.attachment?.url.href ?? null,
			attachmentMediaType: params.attachment?.mediaType ?? null,
			attachmentAlt: params.attachment?.alt ?? null,
			visibility: 'public',
			publishedAt: publishedDate
		});
	}

	const note = new Note({
		id: noteId,
		attribution: ctx.getActorUri(params.username),
		content: params.contentHtml,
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
		const followers = params.actorId ? await getAcceptedFollowerRecipients(params.actorId) : [];
		if (followers.length > 0) {
			await ctx.sendActivity({ identifier: params.username }, followers, createActivity, {
				preferSharedInbox: true
			});
		}
	}

	return noteId.href;
}

async function postMastodonStatus(params: {
	instanceDomain: string;
	accessToken: string;
	status: string;
	postToMastodon?: boolean;
	mediaIds?: string[];
}): Promise<string | null> {
	const mastodonToken = params.accessToken ? decryptSecret(params.accessToken) : '';
	if (!params.postToMastodon || !mastodonToken || isPrivateHost(params.instanceDomain)) {
		return null;
	}

	const payload: { status: string; visibility: 'public'; media_ids?: string[] } = {
		status: params.status,
		visibility: 'public'
	};
	if (params.mediaIds && params.mediaIds.length > 0) {
		payload.media_ids = params.mediaIds;
	}

	try {
		const resp = await safePublicFetch(
			`https://${params.instanceDomain}/api/v1/statuses`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bearer ${mastodonToken}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify(payload),
				signal: AbortSignal.timeout(10000)
			},
			0
		);
		if (resp.ok) {
			const data = (await resp.json()) as { url?: string };
			return data.url ?? null;
		}
	} catch {
		// Best-effort Mastodon cross-post
	}

	return null;
}

async function pollMastodonMediaReady(
	instanceDomain: string,
	mastodonToken: string,
	mediaId: string
): Promise<void> {
	for (let attempt = 0; attempt < 5; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 800));
		const pollRes = await safePublicFetch(
			`https://${instanceDomain}/api/v1/media/${encodeURIComponent(mediaId)}`,
			{
				headers: { Authorization: `Bearer ${mastodonToken}` },
				signal: AbortSignal.timeout(5000)
			},
			0
		);
		if (pollRes.status === 200) break;
		if (pollRes.status !== 206) break;
	}
}

async function uploadCoverArtToMastodon(params: {
	instanceDomain: string;
	accessToken: string;
	coverUrl: string;
	altText: string;
}): Promise<string | null> {
	const mastodonToken = params.accessToken ? decryptSecret(params.accessToken) : '';
	if (!mastodonToken || isPrivateHost(params.instanceDomain)) return null;
	try {
		const safeCover = assertPublicHttpUrl(params.coverUrl, 'cover URL');
		const coverRes = await safePublicFetch(safeCover.href, {
			signal: AbortSignal.timeout(8000)
		});
		if (!coverRes.ok) return null;
		const contentType = (coverRes.headers.get('content-type') || '').toLowerCase().split(';')[0];
		if (!contentType.startsWith('image/')) return null;
		const declaredLen = Number.parseInt(coverRes.headers.get('content-length') || '0', 10);
		if (declaredLen > 5 * 1024 * 1024) return null;
		const bytes = new Uint8Array(await coverRes.arrayBuffer());
		if (bytes.byteLength === 0 || bytes.byteLength > 5 * 1024 * 1024) return null;

		const ext =
			contentType === 'image/png'
				? 'png'
				: contentType === 'image/webp'
					? 'webp'
					: contentType === 'image/gif'
						? 'gif'
						: 'jpg';
		const form = new FormData();
		form.append('file', new Blob([bytes], { type: contentType }), `cover.${ext}`);
		form.append('description', params.altText.slice(0, 1500));

		const mediaRes = await safePublicFetch(
			`https://${params.instanceDomain}/api/v2/media`,
			{
				method: 'POST',
				headers: { Authorization: `Bearer ${mastodonToken}` },
				body: form,
				signal: AbortSignal.timeout(15000)
			},
			0
		);
		if (!mediaRes.ok) return null;
		const mediaBody = (await mediaRes.json()) as { id?: string };
		if (!mediaBody.id) return null;
		if (mediaRes.status === 202) {
			await pollMastodonMediaReady(params.instanceDomain, mastodonToken, mediaBody.id);
		}
		return mediaBody.id;
	} catch {
		return null;
	}
}

export async function boostNoteOnMastodon(params: {
	instanceDomain: string;
	accessToken: string;
	noteUri: string;
}): Promise<{ mastodonUrl: string | null; mastodonWarning: string | null }> {
	const mastodonToken = params.accessToken ? decryptSecret(params.accessToken) : '';
	if (!mastodonToken || isPrivateHost(params.instanceDomain)) {
		return { mastodonUrl: null, mastodonWarning: null };
	}
	try {
		const searchUrl = new URL(`https://${params.instanceDomain}/api/v2/search`);
		searchUrl.searchParams.set('q', params.noteUri);
		searchUrl.searchParams.set('type', 'statuses');
		searchUrl.searchParams.set('resolve', 'true');
		searchUrl.searchParams.set('limit', '1');

		const searchRes = await safePublicFetch(
			searchUrl.href,
			{
				headers: { Authorization: `Bearer ${mastodonToken}` },
				signal: AbortSignal.timeout(10000)
			},
			0
		);
		if (searchRes.status === 401 || searchRes.status === 403) {
			return {
				mastodonUrl: null,
				mastodonWarning: `Boost requires search permission on ${params.instanceDomain}. Sign out and back in to re-authorize, or choose "Post natively to Mastodon".`
			};
		}
		if (!searchRes.ok) {
			return {
				mastodonUrl: null,
				mastodonWarning: `Could not resolve your FediScrobble post on ${params.instanceDomain} (HTTP ${searchRes.status}).`
			};
		}
		const searchData = (await searchRes.json()) as {
			statuses?: Array<{ id?: string; url?: string }>;
		};
		const statusId = searchData.statuses?.[0]?.id;
		if (!statusId) {
			return {
				mastodonUrl: null,
				mastodonWarning: `${params.instanceDomain} has not indexed your FediScrobble post yet. Try again shortly or choose "Post natively to Mastodon".`
			};
		}

		const reblogRes = await safePublicFetch(
			`https://${params.instanceDomain}/api/v1/statuses/${encodeURIComponent(statusId)}/reblog`,
			{
				method: 'POST',
				headers: { Authorization: `Bearer ${mastodonToken}` },
				signal: AbortSignal.timeout(10000)
			},
			0
		);
		if (!reblogRes.ok) {
			return {
				mastodonUrl: null,
				mastodonWarning: `Could not boost your post on ${params.instanceDomain} (HTTP ${reblogRes.status}).`
			};
		}
		const reblogData = (await reblogRes.json()) as { url?: string; reblog?: { url?: string } };
		return {
			mastodonUrl: reblogData.url ?? reblogData.reblog?.url ?? null,
			mastodonWarning: null
		};
	} catch {
		return {
			mastodonUrl: null,
			mastodonWarning: `Could not reach ${params.instanceDomain} to boost your post.`
		};
	}
}

export async function backfillRemoteActorOutbox(
	remoteActorId: string,
	outboxUrl: string,
	limit = 20
): Promise<number> {
	let safeOutbox: URL;
	try {
		safeOutbox = assertPublicHttpUrl(outboxUrl, 'remote outbox URL');
	} catch {
		return 0;
	}
	const [actorRow] = await db
		.select({ id: actors.id, uri: actors.uri, isLocal: actors.isLocal })
		.from(actors)
		.where(eq(actors.id, remoteActorId))
		.limit(1);
	if (!actorRow || actorRow.isLocal) return 0;

	let actorOrigin: string;
	try {
		actorOrigin = new URL(actorRow.uri).origin;
	} catch {
		return 0;
	}

	const fetchJson = async (urlStr: string) => {
		const valid = assertPublicHttpUrl(urlStr, 'remote outbox page URL');
		const res = await safePublicFetch(valid.href, {
			headers: { Accept: 'application/activity+json, application/ld+json' },
			signal: AbortSignal.timeout(8000)
		});
		if (!res.ok) return null;
		return (await res.json()) as Record<string, unknown>;
	};

	try {
		const root = await fetchJson(safeOutbox.href);
		if (!root) return 0;
		let items: unknown[] = [];
		if (Array.isArray(root.orderedItems)) {
			items = root.orderedItems;
		} else if (Array.isArray(root.items)) {
			items = root.items;
		} else if (typeof root.first === 'string') {
			const page = await fetchJson(root.first);
			if (page && Array.isArray(page.orderedItems)) items = page.orderedItems;
			else if (page && Array.isArray(page.items)) items = page.items;
		} else if (
			root.first &&
			typeof root.first === 'object' &&
			Array.isArray((root.first as { orderedItems?: unknown[] }).orderedItems)
		) {
			items = (root.first as { orderedItems: unknown[] }).orderedItems;
		}

		let imported = 0;
		for (const raw of items.slice(0, Math.max(1, Math.min(limit, 50)))) {
			if (!raw || typeof raw !== 'object') continue;
			const act = raw as Record<string, unknown>;
			if (act.type !== 'Listen') continue;
			const idHref = typeof act.id === 'string' ? act.id : null;
			if (!idHref) continue;
			try {
				if (new URL(idHref).origin !== actorOrigin) continue;
			} catch {
				continue;
			}
			const toArr = Array.isArray(act.to) ? act.to : typeof act.to === 'string' ? [act.to] : [];
			const ccArr = Array.isArray(act.cc) ? act.cc : typeof act.cc === 'string' ? [act.cc] : [];
			const isDirectPublic = toArr.includes(PUBLIC_COLLECTION.href);
			const isPublic = isDirectPublic || ccArr.includes(PUBLIC_COLLECTION.href);
			if (!isPublic) continue;

			const obj = act.object;
			if (!obj || typeof obj !== 'object') continue;
			const audio = obj as Record<string, unknown>;
			if (audio.type !== 'Audio') continue;

			const trackName = typeof audio.name === 'string' ? audio.name.trim() : '';
			let artistName = '';
			const attr = audio.attributedTo;
			if (Array.isArray(attr)) {
				artistName = attr
					.map((a) =>
						typeof a === 'object' && a && typeof (a as { name?: unknown }).name === 'string'
							? (a as { name: string }).name.trim()
							: ''
					)
					.filter(Boolean)
					.join(', ');
			} else if (
				attr &&
				typeof attr === 'object' &&
				typeof (attr as { name?: unknown }).name === 'string'
			) {
				artistName = (attr as { name: string }).name.trim();
			}
			let albumName = '';
			const ctxVal = audio.context;
			if (Array.isArray(ctxVal) && ctxVal[0] && typeof ctxVal[0] === 'object') {
				const cname = (ctxVal[0] as { name?: unknown }).name;
				if (typeof cname === 'string') albumName = cname.trim();
			} else if (
				ctxVal &&
				typeof ctxVal === 'object' &&
				typeof (ctxVal as { name?: unknown }).name === 'string'
			) {
				albumName = (ctxVal as { name: string }).name.trim();
			}
			if (!artistName && typeof audio.summary === 'string' && audio.summary.includes(' - ')) {
				const [art, ...rest] = audio.summary.split(' - ');
				artistName = art.trim();
				albumName = albumName || rest.join(' - ').trim();
			}
			if (!trackName || !artistName) continue;

			const pubRaw =
				typeof act.published === 'string'
					? act.published
					: typeof audio.published === 'string'
						? audio.published
						: null;
			const pubDate = pubRaw ? new Date(pubRaw) : new Date();
			if (Number.isNaN(pubDate.getTime())) continue;
			const listenedAt = pubDate.getTime() > Date.now() + 10 * 60 * 1000 ? new Date() : pubDate;

			await recordScrobble(remoteActorId, {
				trackName,
				artistName,
				albumName,
				listenedAt,
				visibility: isDirectPublic ? 'public' : 'unlisted',
				source: 'activitypub',
				apActivityUri: idHref,
				skipFederation: true
			});
			imported += 1;
		}
		return imported;
	} catch {
		return 0;
	}
}

export async function discoverAndBackfillRemoteActorOutbox(
	remoteActorId: string,
	remoteActorUri: string,
	limit = 20
): Promise<number> {
	try {
		const validUri = assertPublicHttpUrl(remoteActorUri, 'remote actor URI');
		const ctx = federation.createContext(new URL(getPublicOrigin()), undefined);
		const remoteActor = await ctx.lookupObject(validUri);
		if (!remoteActor || !isActor(remoteActor) || !remoteActor.outboxId) return 0;
		return backfillRemoteActorOutbox(remoteActorId, remoteActor.outboxId.href, limit);
	} catch {
		return 0;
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
	mastodonMode?: MastodonCrossPostMode;
}): Promise<{ noteUri: string; mastodonUrl: string | null; mastodonWarning: string | null }> {
	const origin = getPublicOrigin();
	const profileUrl = `${origin}/users/${encodeURIComponent(params.username)}`;
	const spinLine = params.albumName
		? `Spinning "${params.trackName}" by ${params.artistName} (${params.albumName})`
		: `Spinning "${params.trackName}" by ${params.artistName}`;
	const plainStatus = params.comment?.trim()
		? `${params.comment.trim()}\n\n${spinLine}\n${profileUrl}`
		: `${spinLine}\n${profileUrl}`;

	let attachment: { url: URL; mediaType: string; alt: string } | null = null;
	if (params.coverUrl) {
		try {
			const coverParsed = assertPublicHttpUrl(params.coverUrl, 'cover URL');
			attachment = {
				url: coverParsed,
				mediaType: inferImageMediaType(coverParsed.href),
				alt: `Album artwork for ${params.albumName || params.trackName} by ${params.artistName}`
			};
		} catch {
			// ignore invalid cover URL
		}
	}

	const contentHtml = `${
		params.comment?.trim() ? `<p>${escapeHtml(params.comment.trim())}</p>` : ''
	}<p>${escapeHtml(spinLine)}</p><p><a href="${escapeHtml(profileUrl)}">${escapeHtml(profileUrl)}</a></p>`;

	const noteUri = await publishPublicNote({
		origin,
		actorId: params.actorId,
		username: params.username,
		contentHtml,
		attachment
	});

	let mastodonUrl: string | null = null;
	let mastodonWarning: string | null = null;

	if (params.postToMastodon) {
		const mode: MastodonCrossPostMode = params.mastodonMode ?? 'native';
		if (mode === 'boost') {
			const boosted = await boostNoteOnMastodon({
				instanceDomain: params.instanceDomain,
				accessToken: params.accessToken,
				noteUri
			});
			mastodonUrl = boosted.mastodonUrl;
			mastodonWarning = boosted.mastodonWarning;
		} else {
			let mediaId: string | null = null;
			if (attachment) {
				mediaId = await uploadCoverArtToMastodon({
					instanceDomain: params.instanceDomain,
					accessToken: params.accessToken,
					coverUrl: attachment.url.href,
					altText: attachment.alt
				});
			}
			mastodonUrl = await postMastodonStatus({
				instanceDomain: params.instanceDomain,
				accessToken: params.accessToken,
				status: plainStatus,
				postToMastodon: true,
				mediaIds: mediaId ? [mediaId] : undefined
			});
		}
	}

	return { noteUri, mastodonUrl, mastodonWarning };
}

export async function publishCollageToFediverse(params: {
	actorId?: string;
	username: string;
	instanceDomain: string;
	accessToken: string;
	size: 3 | 4 | 5;
	period: StatsPeriod;
	png: Buffer;
	altText: string;
	caption?: string;
	postToMastodon?: boolean;
	mastodonMode?: MastodonCrossPostMode;
}): Promise<{
	noteUri: string;
	snapshotUrl: string;
	mastodonUrl: string | null;
	mastodonWarning: string | null;
}> {
	const origin = getPublicOrigin();
	const profileUrl = `${origin}/users/${encodeURIComponent(params.username)}`;
	const resolvedActorId =
		params.actorId ?? (await findLocalUserByUsername(params.username))?.actor.id ?? null;

	const snapshotId = crypto.randomUUID();
	const snapshotUrl = `${origin}/api/v1/collages/${snapshotId}.png`;
	if (resolvedActorId) {
		await db.insert(collageSnapshots).values({
			id: snapshotId,
			actorId: resolvedActorId,
			png: params.png,
			altText: params.altText
		});
	}

	const periodText = getStatsPeriodCaptionLabel(params.period);
	const defaultCaption = `My ${params.size}x${params.size} top albums (${periodText}) on FediScrobble`;
	const heading = params.caption?.trim() || defaultCaption;
	const plainStatus = `${heading}\n${profileUrl}`;

	const contentHtml = `<p>${escapeHtml(heading)}</p><p><a href="${escapeHtml(profileUrl)}">${escapeHtml(profileUrl)}</a></p>`;

	const noteUri = await publishPublicNote({
		origin,
		actorId: resolvedActorId,
		username: params.username,
		contentHtml,
		attachment: {
			url: new URL(snapshotUrl),
			mediaType: 'image/png',
			alt: params.altText
		}
	});

	let mastodonUrl: string | null = null;
	let mastodonWarning: string | null = null;
	const mode: MastodonCrossPostMode = params.mastodonMode ?? 'native';
	const mastodonToken = params.accessToken ? decryptSecret(params.accessToken) : '';

	if (params.postToMastodon && mastodonToken && !isPrivateHost(params.instanceDomain)) {
		if (mode === 'boost') {
			const boosted = await boostNoteOnMastodon({
				instanceDomain: params.instanceDomain,
				accessToken: params.accessToken,
				noteUri
			});
			mastodonUrl = boosted.mastodonUrl;
			mastodonWarning = boosted.mastodonWarning;
		} else {
			try {
				const form = new FormData();
				form.append(
					'file',
					new Blob([new Uint8Array(params.png)], { type: 'image/png' }),
					'collage.png'
				);
				form.append('description', params.altText.slice(0, 1500));

				const mediaRes = await safePublicFetch(
					`https://${params.instanceDomain}/api/v2/media`,
					{
						method: 'POST',
						headers: { Authorization: `Bearer ${mastodonToken}` },
						body: form,
						signal: AbortSignal.timeout(15000)
					},
					0
				);

				if (!mediaRes.ok) {
					return {
						noteUri,
						snapshotUrl,
						mastodonUrl: null,
						mastodonWarning: `Collage upload to ${params.instanceDomain} failed (HTTP ${mediaRes.status}). Sign out and back in to re-authorize, or choose "Boost FediScrobble post".`
					};
				}

				const mediaBody = (await mediaRes.json()) as { id?: string };
				const mediaId = mediaBody.id;
				if (!mediaId) {
					return {
						noteUri,
						snapshotUrl,
						mastodonUrl: null,
						mastodonWarning: `Collage upload to ${params.instanceDomain} did not return a media ID.`
					};
				}

				if (mediaRes.status === 202) {
					await pollMastodonMediaReady(params.instanceDomain, mastodonToken, mediaId);
				}

				mastodonUrl = await postMastodonStatus({
					instanceDomain: params.instanceDomain,
					accessToken: params.accessToken,
					status: plainStatus,
					postToMastodon: true,
					mediaIds: [mediaId]
				});
			} catch {
				mastodonWarning = `Could not reach ${params.instanceDomain} to cross-post your collage.`;
			}
		}
	}

	return { noteUri, snapshotUrl, mastodonUrl, mastodonWarning };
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

	const [acct] = await db
		.select({ username: localAccounts.username })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, actorId))
		.limit(1);
	if (acct) {
		void broadcastActorUpdate(acct.username);
	}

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

	const documentLoader = await getOptionalSignedDocumentLoader(ctx, username);
	const targetObj = documentLoader
		? await ctx.lookupObject(targetParsed, { documentLoader })
		: await ctx.lookupObject(targetParsed);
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
		const followers = await getAcceptedFollowerRecipients(actorId);
		if (followers.length > 0) {
			await ctx.sendActivity({ identifier: username }, followers, moveActivity, {
				preferSharedInbox: true
			});
		}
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

	const [acct] = await db
		.select({ username: localAccounts.username })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, actorId))
		.limit(1);
	if (acct) {
		void broadcastActorUpdate(acct.username);
	}
}

export function buildAccountDeleteActivity(origin: string, username: string): Delete {
	const ctx = federation.createContext(new URL(origin), undefined);
	const actorUri = ctx.getActorUri(username);
	const followersUri = ctx.getFollowersUri(username);
	return new Delete({
		id: new URL(`/users/${encodeURIComponent(username)}/deletes/${crypto.randomUUID()}`, origin),
		actor: actorUri,
		object: actorUri,
		to: PUBLIC_COLLECTION,
		ccs: [followersUri],
		published: Temporal.Instant.fromEpochMilliseconds(Date.now())
	});
}

export async function deleteLocalAccount(params: {
	actorId: string;
	username: string;
	instanceDomain: string;
	accessToken: string;
}): Promise<void> {
	const origin = getPublicOrigin();

	// 1. Send signed ActivityPub Delete(Person) BEFORE deleting the actor/keypair row
	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1') {
		const ctx = federation.createContext(new URL(origin), undefined);
		const deleteActivity = buildAccountDeleteActivity(origin, params.username);
		const followers = await getAcceptedFollowerRecipients(params.actorId);
		const relays = await db
			.select()
			.from(relaySubscriptions)
			.where(eq(relaySubscriptions.enabled, true));
		const relayRecipients: Recipient[] = relays.map((r) => ({
			id: new URL(r.relayUri),
			inboxId: new URL(r.inboxUri)
		}));

		// Deliver immediately per unique inbox so one unreachable server never blocks others
		const deliveredInboxes = new Set<string>();
		const targets = [...followers, ...relayRecipients];
		for (const recipient of targets) {
			const inboxKey = recipient.endpoints?.sharedInbox?.href ?? recipient.inboxId?.href ?? '';
			if (!inboxKey || deliveredInboxes.has(inboxKey)) continue;
			deliveredInboxes.add(inboxKey);
			try {
				await ctx.sendActivity({ identifier: params.username }, recipient, deleteActivity, {
					preferSharedInbox: true,
					immediate: true
				});
			} catch {
				// Best-effort tombstone delivery; never block account deletion on remote downtime
			}
		}
	}

	// 2. Best-effort revoke Mastodon OAuth token
	const mastodonToken = params.accessToken ? decryptSecret(params.accessToken) : '';
	if (mastodonToken && params.instanceDomain && !isPrivateHost(params.instanceDomain)) {
		try {
			const [app] = await db
				.select()
				.from(oauthApps)
				.where(eq(oauthApps.instanceDomain, params.instanceDomain))
				.limit(1);
			if (app) {
				await safePublicFetch(
					`https://${params.instanceDomain}/oauth/revoke`,
					{
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							client_id: app.clientId,
							client_secret: decryptSecret(app.clientSecret),
							token: mastodonToken
						}),
						signal: AbortSignal.timeout(5_000)
					},
					0
				);
			}
		} catch {
			// Best-effort revocation
		}
	}

	// 3. Best-effort revoke ATProto OAuth mirror token if connected
	try {
		const [atMirror] = await db
			.select()
			.from(mirrors)
			.where(and(eq(mirrors.actorId, params.actorId), eq(mirrors.provider, 'atproto')))
			.limit(1);
		if (
			atMirror &&
			atMirror.authMode === 'oauth' &&
			atMirror.oauthRevocationEndpoint &&
			atMirror.oauthDpopKeyEnc &&
			atMirror.oauthAccessTokenEnc
		) {
			await revokeAtProtoOAuthToken({
				token: decryptSecret(atMirror.oauthAccessTokenEnc),
				dpopKeyJwk: decryptSecret(atMirror.oauthDpopKeyEnc),
				revocationEndpoint: atMirror.oauthRevocationEndpoint,
				clientId: `${origin}/oauth-client-metadata.json`,
				dpopNonce: atMirror.oauthAsDpopNonce ?? undefined
			});
		}
	} catch {
		// Best-effort revocation
	}

	// 4. Delete actor row (FK cascades remove all child records)
	await db.delete(actors).where(eq(actors.id, params.actorId));

	try {
		const { invalidateNeighborCache } = await import('./reports');
		invalidateNeighborCache();
	} catch {
		// Ignore if reports module fails to load
	}
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}
