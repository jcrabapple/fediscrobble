import { and, eq } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from './crypto';
import { db } from './db';
import { actors, apFollows, mirrors } from './db/schema';
import { getPublicOrigin } from './federation';
import {
	recordScrobble,
	registerScrobbleMirrorHook,
	updateNowPlaying,
	type FederatedScrobblePayload,
	type ScrobbleInput
} from './scrobble';
import { assertPublicHttpUrl, safePublicFetch } from './url';

export const TEAL_PLAY_COLLECTION = 'fm.teal.feed.play';

export interface TealPlayArtist {
	artistName: string;
	artistMbId?: string;
}

export interface TealPlayRecord {
	$type: 'fm.teal.feed.play';
	trackName: string;
	artists?: TealPlayArtist[];
	artistNames?: string[];
	releaseName?: string;
	releaseMbId?: string;
	recordingMbId?: string;
	duration?: number; // seconds
	playedTime?: string; // ISO 8601
	musicServiceBaseDomain?: string;
	submissionClientAgent?: string;
}

export function encryptMirrorSecret(plaintext: string): string {
	return encryptSecret(plaintext);
}

export function decryptMirrorSecret(encoded: string): string {
	return decryptSecret(encoded);
}

export function scrobbleToTealPlayRecord(
	payload: Pick<
		FederatedScrobblePayload,
		| 'trackName'
		| 'artistName'
		| 'albumName'
		| 'durationMs'
		| 'releaseMbid'
		| 'recordingMbid'
		| 'listenedAt'
	>,
	originFallback?: string
): TealPlayRecord {
	const domain = new URL(getPublicOrigin(originFallback)).host;
	return {
		$type: TEAL_PLAY_COLLECTION,
		trackName: payload.trackName,
		artists: [{ artistName: payload.artistName }],
		...(payload.albumName ? { releaseName: payload.albumName } : {}),
		...(payload.releaseMbid ? { releaseMbId: payload.releaseMbid } : {}),
		...(payload.recordingMbid ? { recordingMbId: payload.recordingMbid } : {}),
		...(payload.durationMs && payload.durationMs > 0
			? { duration: Math.round(payload.durationMs / 1000) }
			: {}),
		playedTime: payload.listenedAt.toISOString(),
		musicServiceBaseDomain: domain,
		submissionClientAgent: 'FediScrobble/0.4.0'
	};
}

export function tealPlayRecordToScrobbleInput(
	record: Partial<TealPlayRecord>,
	atUri: string
): ScrobbleInput | null {
	const trackName = record.trackName?.trim() || '';
	const artistFromObjects =
		record.artists
			?.map((a) => a.artistName?.trim())
			.filter(Boolean)
			.join(', ') || '';
	const artistFromLegacy =
		record.artistNames
			?.map((n) => n?.trim())
			.filter(Boolean)
			.join(', ') || '';
	const artistName = artistFromObjects || artistFromLegacy;

	if (!trackName || !artistName) return null;

	const parsedTime = record.playedTime ? new Date(record.playedTime) : new Date();
	const nowMs = Date.now();
	let listenedAt = Number.isNaN(parsedTime.getTime()) ? new Date(nowMs) : parsedTime;
	if (listenedAt.getTime() > nowMs + 10 * 60 * 1000) {
		listenedAt = new Date(nowMs);
	}
	const durationMs =
		typeof record.duration === 'number' && Number.isFinite(record.duration) && record.duration > 0
			? Math.round(record.duration * 1000)
			: null;

	return {
		trackName,
		artistName,
		albumName: record.releaseName?.trim() || '',
		durationMs,
		releaseMbid: record.releaseMbId?.trim() || null,
		recordingMbid: record.recordingMbId?.trim() || null,
		listenedAt,
		source: 'atproto',
		visibility: 'public',
		apActivityUri: atUri,
		skipFederation: true
	};
}

export async function resolveAtProtoIdentity(
	rawIdentifier: string,
	explicitPdsUrl?: string
): Promise<{ handle: string; did: string; pdsUrl: string }> {
	const cleaned = rawIdentifier.trim().replace(/^@/, '').toLowerCase();
	if (!cleaned) {
		throw new Error('ATProto handle or DID is required');
	}

	let did = cleaned;
	let handle = cleaned;

	if (!cleaned.startsWith('did:')) {
		const resolveUrl = `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(cleaned)}`;
		const res = await safePublicFetch(resolveUrl, {
			headers: { 'User-Agent': 'FediScrobble/0.4.0' },
			signal: AbortSignal.timeout(8000)
		});
		if (!res.ok) {
			throw new Error(`Could not resolve ATProto handle "${cleaned}" (HTTP ${res.status})`);
		}
		const body = (await res.json()) as { did?: string };
		if (!body.did) {
			throw new Error(`No DID returned for ATProto handle "${cleaned}"`);
		}
		did = body.did;
	}

	let pdsUrl = explicitPdsUrl?.trim() ? assertPublicHttpUrl(explicitPdsUrl, 'PDS URL').origin : '';

	if (!pdsUrl) {
		let docUrl: string;
		if (did.startsWith('did:plc:')) {
			if (!/^did:plc:[a-z0-9]{4,64}$/.test(did)) {
				throw new Error(`Invalid did:plc identifier: ${did}`);
			}
			docUrl = `https://plc.directory/${encodeURIComponent(did)}`;
		} else if (did.startsWith('did:web:')) {
			const segments = did.slice('did:web:'.length).split(':').filter(Boolean);
			if (segments.length === 0) {
				throw new Error(`Invalid did:web identifier: ${did}`);
			}
			const host = decodeURIComponent(segments[0]);
			if (!/^[a-z0-9.-]+(?::\d+)?$/i.test(host)) {
				throw new Error(`Invalid did:web host: ${host}`);
			}
			const subPath =
				segments.length > 1
					? `/${segments
							.slice(1)
							.map((s) => encodeURIComponent(decodeURIComponent(s)))
							.join('/')}/did.json`
					: '/.well-known/did.json';
			docUrl = assertPublicHttpUrl(`https://${host}${subPath}`, 'DID document URL').href;
		} else {
			throw new Error(`Unsupported DID method: ${did}`);
		}

		const docRes = await safePublicFetch(docUrl, {
			headers: { 'User-Agent': 'FediScrobble/0.4.0' },
			signal: AbortSignal.timeout(8000)
		});
		if (!docRes.ok) {
			throw new Error(`Failed to fetch DID document for ${did}`);
		}
		const doc = (await docRes.json()) as {
			alsoKnownAs?: string[];
			service?: Array<{ id?: string; type?: string; serviceEndpoint?: string }>;
		};
		const pdsService = doc.service?.find(
			(s) => s.id === '#atproto_pds' || s.type === 'AtprotoPersonalDataServer'
		);
		if (!pdsService?.serviceEndpoint) {
			throw new Error(`No ATProto PDS endpoint found in DID document for ${did}`);
		}
		pdsUrl = assertPublicHttpUrl(pdsService.serviceEndpoint, 'PDS endpoint').origin;

		if (handle.startsWith('did:') && doc.alsoKnownAs?.[0]?.startsWith('at://')) {
			handle = doc.alsoKnownAs[0].slice('at://'.length);
		}
	}

	return { handle, did, pdsUrl };
}

export async function fetchAtProtoTealPlays(
	pdsUrl: string,
	did: string,
	limit = 50
): Promise<Array<{ uri: string; value: TealPlayRecord }>> {
	const safeOrigin = assertPublicHttpUrl(pdsUrl, 'PDS URL').origin;
	const listUrl = new URL('/xrpc/com.atproto.repo.listRecords', safeOrigin);
	listUrl.searchParams.set('repo', did);
	listUrl.searchParams.set('collection', TEAL_PLAY_COLLECTION);
	listUrl.searchParams.set('limit', String(Math.min(100, Math.max(1, limit))));

	const res = await safePublicFetch(listUrl.href, {
		headers: { 'User-Agent': 'FediScrobble/0.4.0' },
		signal: AbortSignal.timeout(10000)
	});

	if (!res.ok) {
		throw new Error(`ATProto listRecords failed (HTTP ${res.status})`);
	}

	const data = (await res.json()) as {
		records?: Array<{ uri: string; value: TealPlayRecord }>;
	};
	return data.records ?? [];
}

async function createAtProtoSession(
	pdsUrl: string,
	identifier: string,
	appPassword: string
): Promise<{ accessJwt: string; did: string }> {
	const safeOrigin = assertPublicHttpUrl(pdsUrl, 'PDS URL').origin;
	const res = await safePublicFetch(`${safeOrigin}/xrpc/com.atproto.server.createSession`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'User-Agent': 'FediScrobble/0.4.0'
		},
		body: JSON.stringify({ identifier, password: appPassword }),
		signal: AbortSignal.timeout(10000)
	});

	if (!res.ok) {
		throw new Error(`ATProto createSession failed (HTTP ${res.status})`);
	}

	const data = (await res.json()) as { accessJwt?: string; did?: string };
	if (!data.accessJwt || !data.did) {
		throw new Error('ATProto session response missing accessJwt or did');
	}
	return { accessJwt: data.accessJwt, did: data.did };
}

const ATPROTO_SESSION_TTL_MS = 25 * 60 * 1000;
const atprotoSessionCache = new Map<
	string,
	{ accessJwt: string; did: string; expiresAt: number }
>();

async function getOrCreateAtProtoSession(
	pdsUrl: string,
	identifier: string,
	appPassword: string,
	forceRefresh = false
): Promise<{ accessJwt: string; did: string }> {
	const safeOrigin = assertPublicHttpUrl(pdsUrl, 'PDS URL').origin;
	const cacheKey = `${safeOrigin}::${identifier}`;
	if (!forceRefresh) {
		const cached = atprotoSessionCache.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) {
			return { accessJwt: cached.accessJwt, did: cached.did };
		}
	}
	const session = await createAtProtoSession(safeOrigin, identifier, appPassword);
	atprotoSessionCache.set(cacheKey, {
		...session,
		expiresAt: Date.now() + ATPROTO_SESSION_TTL_MS
	});
	return session;
}

export async function mirrorScrobbleToAtProto(
	payload: FederatedScrobblePayload & { source: string }
): Promise<void> {
	if (payload.visibility !== 'public' || payload.source === 'atproto') return;

	const [mirror] = await db
		.select()
		.from(mirrors)
		.where(
			and(
				eq(mirrors.actorId, payload.actorId),
				eq(mirrors.provider, 'atproto'),
				eq(mirrors.enabled, true),
				eq(mirrors.syncOutbound, true)
			)
		)
		.limit(1);

	if (!mirror || !mirror.pdsUrl || !mirror.did || !mirror.credentialsEnc) return;

	try {
		const appPassword = decryptMirrorSecret(mirror.credentialsEnc);
		if (!appPassword) return;

		const identifier = mirror.handle || mirror.did;
		let session = await getOrCreateAtProtoSession(mirror.pdsUrl, identifier, appPassword);
		const record = scrobbleToTealPlayRecord(payload);
		const safeOrigin = assertPublicHttpUrl(mirror.pdsUrl, 'PDS URL').origin;

		let res = await safePublicFetch(`${safeOrigin}/xrpc/com.atproto.repo.createRecord`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${session.accessJwt}`,
				'Content-Type': 'application/json',
				'User-Agent': 'FediScrobble/0.4.0'
			},
			body: JSON.stringify({
				repo: session.did,
				collection: TEAL_PLAY_COLLECTION,
				record
			}),
			signal: AbortSignal.timeout(10000)
		});

		if (res.status === 401) {
			session = await getOrCreateAtProtoSession(mirror.pdsUrl, identifier, appPassword, true);
			res = await safePublicFetch(`${safeOrigin}/xrpc/com.atproto.repo.createRecord`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${session.accessJwt}`,
					'Content-Type': 'application/json',
					'User-Agent': 'FediScrobble/0.4.0'
				},
				body: JSON.stringify({
					repo: session.did,
					collection: TEAL_PLAY_COLLECTION,
					record
				}),
				signal: AbortSignal.timeout(10000)
			});
		}

		if (!res.ok) {
			throw new Error(`createRecord HTTP ${res.status}`);
		}

		await db
			.update(mirrors)
			.set({ lastSyncAt: new Date(), lastError: null })
			.where(eq(mirrors.id, mirror.id));
	} catch (err) {
		await db
			.update(mirrors)
			.set({ lastError: err instanceof Error ? err.message : 'Outbound ATProto mirror failed' })
			.where(eq(mirrors.id, mirror.id));
	}
}

registerScrobbleMirrorHook(mirrorScrobbleToAtProto);

export async function syncActorAtProtoMirror(actorId: string): Promise<{
	fetched: number;
	imported: number;
	duplicates: number;
}> {
	const [mirror] = await db
		.select()
		.from(mirrors)
		.where(
			and(
				eq(mirrors.actorId, actorId),
				eq(mirrors.provider, 'atproto'),
				eq(mirrors.enabled, true),
				eq(mirrors.syncInbound, true)
			)
		)
		.limit(1);

	if (!mirror || !mirror.pdsUrl || !mirror.did) {
		throw new Error('No enabled ATProto mirror configured');
	}

	const records = await fetchAtProtoTealPlays(mirror.pdsUrl, mirror.did, 50);
	let imported = 0;
	let duplicates = 0;
	let latestTime = mirror.watermarkAt?.getTime() ?? 0;

	for (const rec of records) {
		const input = tealPlayRecordToScrobbleInput(rec.value, rec.uri);
		if (!input) continue;

		const res = await recordScrobble(actorId, input);
		if (res.status === 'recorded') {
			imported += 1;
		} else {
			duplicates += 1;
		}
		if (input.listenedAt && input.listenedAt.getTime() > latestTime) {
			latestTime = input.listenedAt.getTime();
		}
	}

	await db
		.update(mirrors)
		.set({
			watermarkAt: latestTime > 0 ? new Date(latestTime) : mirror.watermarkAt,
			lastSyncAt: new Date(),
			lastError: null
		})
		.where(eq(mirrors.id, mirror.id));

	return { fetched: records.length, imported, duplicates };
}

export async function importAtProtoFriendPlays(
	viewerActorId: string,
	rawFriendHandle: string
): Promise<{ friendHandle: string; did: string; imported: number; duplicates: number }> {
	// Always resolve authoritative PDS from the DID document for third-party friend imports
	const identity = await resolveAtProtoIdentity(rawFriendHandle);
	const records = await fetchAtProtoTealPlays(identity.pdsUrl, identity.did, 30);

	const friendUri = `at://${identity.did}`;
	const friendHandle = `@${identity.handle}@atproto`;

	let [friendActor] = await db.select().from(actors).where(eq(actors.uri, friendUri)).limit(1);

	if (!friendActor) {
		const [inserted] = await db
			.insert(actors)
			.values({
				uri: friendUri,
				handle: friendHandle,
				displayName: identity.handle,
				summary: `ATProto / teal.fm listener (${identity.did})`,
				isLocal: false
			})
			.returning();
		friendActor = inserted;
	} else if (friendActor.handle !== friendHandle) {
		const [updated] = await db
			.update(actors)
			.set({ handle: friendHandle, displayName: identity.handle, updatedAt: new Date() })
			.where(eq(actors.id, friendActor.id))
			.returning();
		friendActor = updated;
	}

	// Follow the ATProto friend so their plays appear in the viewer's Listening Room
	await db
		.insert(apFollows)
		.values({
			followerActorId: viewerActorId,
			targetActorId: friendActor.id,
			state: 'accepted'
		})
		.onConflictDoNothing();

	let imported = 0;
	let duplicates = 0;
	let newestPlay: ScrobbleInput | null = null;

	for (const rec of records) {
		const input = tealPlayRecordToScrobbleInput(rec.value, rec.uri);
		if (!input) continue;

		const res = await recordScrobble(friendActor.id, input);
		if (res.status === 'recorded') {
			imported += 1;
		} else {
			duplicates += 1;
		}
		if (
			input.listenedAt &&
			(!newestPlay?.listenedAt || input.listenedAt.getTime() > newestPlay.listenedAt.getTime())
		) {
			newestPlay = input;
		}
	}

	if (
		newestPlay?.listenedAt &&
		Math.abs(Date.now() - newestPlay.listenedAt.getTime()) < 5 * 60 * 1000
	) {
		await updateNowPlaying(friendActor.id, {
			trackName: newestPlay.trackName,
			artistName: newestPlay.artistName,
			albumName: newestPlay.albumName,
			durationMs: newestPlay.durationMs,
			releaseMbid: newestPlay.releaseMbid,
			visibility: 'public'
		});
	}

	return {
		friendHandle,
		did: identity.did,
		imported,
		duplicates
	};
}

export async function runAtProtoInboundSyncPass(): Promise<{ synced: number; errors: number }> {
	const activeMirrors = await db
		.select({ actorId: mirrors.actorId, id: mirrors.id })
		.from(mirrors)
		.where(
			and(eq(mirrors.provider, 'atproto'), eq(mirrors.enabled, true), eq(mirrors.syncInbound, true))
		);

	let synced = 0;
	let errors = 0;
	for (const m of activeMirrors) {
		try {
			await syncActorAtProtoMirror(m.actorId);
			synced += 1;
		} catch (err) {
			errors += 1;
			await db
				.update(mirrors)
				.set({ lastError: err instanceof Error ? err.message : 'Inbound ATProto sync failed' })
				.where(eq(mirrors.id, m.id));
		}
	}
	return { synced, errors };
}
