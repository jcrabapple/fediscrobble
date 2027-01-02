import { createHash } from 'node:crypto';
import { and, eq, isNotNull, or, sql } from 'drizzle-orm';
import { discoverAtProtoOAuthServer, dpopFetch, refreshAtProtoOAuthToken } from './atproto-oauth';
import { decryptSecret, encryptSecret } from './crypto';
import { db } from './db';
import { actors, apFollows, localAccounts, mirrors, scrobbles } from './db/schema';
import { getPublicOrigin } from './federation';
import {
	recordScrobble,
	registerScrobbleDeleteMirrorHook,
	registerScrobbleEditMirrorHook,
	registerScrobbleMirrorHook,
	updateNowPlaying,
	type FederatedScrobblePayload,
	type ScrobbleInput,
	type ScrobbleVisibility
} from './scrobble';
import { assertPublicHttpUrl, safePublicFetch } from './url';

export const TEAL_PLAY_COLLECTION = 'fm.teal.feed.play';
export const TEAL_ALPHA_PLAY_COLLECTION = 'fm.teal.alpha.feed.play';
export const TEAL_READ_COLLECTIONS = [TEAL_PLAY_COLLECTION, TEAL_ALPHA_PLAY_COLLECTION] as const;

export interface TealPlayArtist {
	artistName: string;
	artistMbId?: string;
}

export interface TealPlayRecord {
	$type: 'fm.teal.feed.play' | 'fm.teal.alpha.feed.play';
	trackName: string;
	artists?: TealPlayArtist[];
	artistNames?: string[];
	releaseName?: string;
	releaseMbId?: string;
	recordingMbId?: string;
	trackMbId?: string;
	isrc?: string;
	originUrl?: string;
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
		| 'trackMbId'
		| 'artistMbids'
		| 'isrc'
		| 'originUrl'
		| 'mediaPlayer'
		| 'listenedAt'
	>,
	originFallback?: string,
	collection: 'fm.teal.feed.play' | 'fm.teal.alpha.feed.play' = TEAL_PLAY_COLLECTION
): TealPlayRecord {
	const domain = new URL(getPublicOrigin(originFallback)).host;
	const artists: TealPlayArtist[] =
		payload.artistMbids && payload.artistMbids.length > 0
			? payload.artistMbids.map((a) => ({
					artistName: a.name,
					...(a.mbid ? { artistMbId: a.mbid } : {})
				}))
			: [{ artistName: payload.artistName }];

	return {
		$type: collection,
		trackName: payload.trackName,
		artists,
		...(payload.albumName ? { releaseName: payload.albumName } : {}),
		...(payload.releaseMbid ? { releaseMbId: payload.releaseMbid } : {}),
		...(payload.recordingMbid ? { recordingMbId: payload.recordingMbid } : {}),
		...(payload.trackMbId ? { trackMbId: payload.trackMbId } : {}),
		...(payload.isrc ? { isrc: payload.isrc } : {}),
		...(payload.originUrl ? { originUrl: payload.originUrl } : {}),
		...(payload.durationMs && payload.durationMs > 0
			? { duration: Math.round(payload.durationMs / 1000) }
			: {}),
		playedTime: payload.listenedAt.toISOString(),
		musicServiceBaseDomain: domain,
		submissionClientAgent: payload.mediaPlayer?.trim() || 'FediScrobble/0.4.0'
	};
}

export function tealPlayRecordToScrobbleInput(
	record: Partial<TealPlayRecord>,
	atUri: string,
	options?: { visibility?: ScrobbleVisibility; skipFederation?: boolean }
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

	const artistMbids =
		record.artists
			?.filter((a) => Boolean(a.artistName?.trim()))
			.map((a) => ({
				name: a.artistName.trim(),
				...(a.artistMbId?.trim() ? { mbid: a.artistMbId.trim() } : {})
			})) ?? null;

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

	const isAlpha = atUri.includes(`/${TEAL_ALPHA_PLAY_COLLECTION}/`);

	return {
		trackName,
		artistName,
		albumName: record.releaseName?.trim() || '',
		durationMs,
		releaseMbid: record.releaseMbId?.trim() || null,
		recordingMbid: record.recordingMbId?.trim() || null,
		trackMbId: record.trackMbId?.trim() || null,
		artistMbids: artistMbids && artistMbids.length > 0 ? artistMbids : null,
		isrc: record.isrc?.trim() || null,
		originUrl: record.originUrl?.trim() || null,
		mediaPlayer:
			record.submissionClientAgent?.trim() || record.musicServiceBaseDomain?.trim() || null,
		listenedAt,
		source: 'atproto',
		visibility: options?.visibility ?? 'public',
		apActivityUri: null,
		atprotoUri: isAlpha ? null : atUri,
		atprotoAlphaUri: isAlpha ? atUri : null,
		skipFederation: options?.skipFederation ?? true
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
	limit = 50,
	options?: { sinceMs?: number; maxPages?: number; knownUris?: Set<string> }
): Promise<Array<{ uri: string; value: TealPlayRecord }>> {
	const safeOrigin = assertPublicHttpUrl(pdsUrl, 'PDS URL').origin;
	const pageLimit = Math.min(100, Math.max(1, limit));
	const maxPages = Math.min(20, Math.max(1, options?.maxPages ?? 3));
	const knownUris = options?.knownUris;

	const seenUris = new Set<string>();
	const collected: Array<{ uri: string; value: TealPlayRecord }> = [];
	let succeededCollections = 0;
	let lastErrorStatus: number | null = null;

	for (const collection of TEAL_READ_COLLECTIONS) {
		let cursor: string | undefined;
		for (let page = 0; page < maxPages; page++) {
			const listUrl = new URL('/xrpc/com.atproto.repo.listRecords', safeOrigin);
			listUrl.searchParams.set('repo', did);
			listUrl.searchParams.set('collection', collection);
			listUrl.searchParams.set('limit', String(pageLimit));
			if (cursor) {
				listUrl.searchParams.set('cursor', cursor);
			}

			const res = await safePublicFetch(listUrl.href, {
				headers: { 'User-Agent': 'FediScrobble/0.4.0' },
				signal: AbortSignal.timeout(10000)
			});

			if (!res.ok) {
				lastErrorStatus = res.status;
				break;
			}

			succeededCollections += 1;
			const data = (await res.json()) as {
				records?: Array<{ uri: string; value: TealPlayRecord }>;
				cursor?: string;
			};
			const pageRecords = data.records ?? [];

			for (const rec of pageRecords) {
				if (!rec?.uri || seenUris.has(rec.uri)) continue;
				seenUris.add(rec.uri);
				collected.push(rec);
			}

			const allKnown =
				pageRecords.length > 0 &&
				Boolean(knownUris) &&
				pageRecords.every((r) => Boolean(r?.uri && knownUris!.has(r.uri)));

			if (!data.cursor || pageRecords.length < pageLimit || allKnown) {
				break;
			}
			cursor = data.cursor;
		}
	}

	if (succeededCollections === 0 && lastErrorStatus !== null) {
		throw new Error(`ATProto listRecords failed (HTTP ${lastErrorStatus})`);
	}

	return collected;
}

async function createAtProtoSession(
	pdsUrl: string,
	identifier: string,
	appPassword: string
): Promise<{ accessJwt: string; refreshJwt?: string; did: string }> {
	const safeOrigin = assertPublicHttpUrl(pdsUrl, 'PDS URL').origin;
	const res = await safePublicFetch(
		`${safeOrigin}/xrpc/com.atproto.server.createSession`,
		{
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'User-Agent': 'FediScrobble/0.4.0'
			},
			body: JSON.stringify({ identifier, password: appPassword }),
			signal: AbortSignal.timeout(10000)
		},
		0
	);

	if (!res.ok) {
		throw new Error(`ATProto createSession failed (HTTP ${res.status})`);
	}

	const data = (await res.json()) as { accessJwt?: string; refreshJwt?: string; did?: string };
	if (!data.accessJwt || !data.did) {
		throw new Error('ATProto session response missing accessJwt or did');
	}
	return { accessJwt: data.accessJwt, refreshJwt: data.refreshJwt, did: data.did };
}

async function refreshAtProtoSession(
	pdsUrl: string,
	refreshJwt: string
): Promise<{ accessJwt: string; refreshJwt?: string; did: string } | null> {
	const safeOrigin = assertPublicHttpUrl(pdsUrl, 'PDS URL').origin;
	const res = await safePublicFetch(
		`${safeOrigin}/xrpc/com.atproto.server.refreshSession`,
		{
			method: 'POST',
			headers: {
				Authorization: `Bearer ${refreshJwt}`,
				'User-Agent': 'FediScrobble/0.4.0'
			},
			signal: AbortSignal.timeout(10000)
		},
		0
	);
	if (!res.ok) return null;
	const data = (await res.json()) as { accessJwt?: string; refreshJwt?: string; did?: string };
	if (!data.accessJwt || !data.did) return null;
	return { accessJwt: data.accessJwt, refreshJwt: data.refreshJwt, did: data.did };
}

async function isExpiredTokenResponse(res: Response): Promise<boolean> {
	if (res.status === 401) return true;
	if (res.status !== 400) return false;
	try {
		const body = (await res.clone().json()) as { error?: string };
		return body?.error === 'ExpiredToken' || body?.error === 'InvalidToken';
	} catch {
		return false;
	}
}

const ATPROTO_SESSION_TTL_MS = 25 * 60 * 1000;
const MAX_ATPROTO_SESSION_CACHE = 200;
const atprotoSessionCache = new Map<
	string,
	{ accessJwt: string; refreshJwt?: string; did: string; expiresAt: number }
>();

export function invalidateAtProtoSessionCache(actorId: string): void {
	const prefix = `${actorId}::`;
	for (const key of atprotoSessionCache.keys()) {
		if (key.startsWith(prefix)) {
			atprotoSessionCache.delete(key);
		}
	}
}

export async function verifyAtProtoCredentials(
	pdsUrl: string,
	identifier: string,
	appPassword: string
): Promise<{ did: string }> {
	const session = await createAtProtoSession(pdsUrl, identifier, appPassword);
	return { did: session.did };
}

async function getOrCreateAtProtoSession(
	actorId: string,
	pdsUrl: string,
	identifier: string,
	appPassword: string,
	forceRefresh = false
): Promise<{ accessJwt: string; did: string }> {
	const safeOrigin = assertPublicHttpUrl(pdsUrl, 'PDS URL').origin;
	const credHash = createHash('sha256').update(appPassword).digest('hex');
	const cacheKey = `${actorId}::${safeOrigin}::${identifier}::${credHash}`;
	const cached = atprotoSessionCache.get(cacheKey);
	if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
		return { accessJwt: cached.accessJwt, did: cached.did };
	}

	let session: { accessJwt: string; refreshJwt?: string; did: string } | null = null;
	if (cached?.refreshJwt) {
		session = await refreshAtProtoSession(safeOrigin, cached.refreshJwt).catch(() => null);
	}
	if (!session) {
		session = await createAtProtoSession(safeOrigin, identifier, appPassword);
	}
	if (atprotoSessionCache.size >= MAX_ATPROTO_SESSION_CACHE) {
		const oldestKey = atprotoSessionCache.keys().next().value;
		if (oldestKey) atprotoSessionCache.delete(oldestKey);
	}
	atprotoSessionCache.set(cacheKey, {
		...session,
		expiresAt: Date.now() + ATPROTO_SESSION_TTL_MS
	});
	return { accessJwt: session.accessJwt, did: session.did };
}

type AtProtoMirrorRow = typeof mirrors.$inferSelect;

function hasOAuthOutboundCredentials(mirror: AtProtoMirrorRow): boolean {
	return (
		mirror.authMode === 'oauth' &&
		Boolean(mirror.oauthAccessTokenEnc) &&
		Boolean(mirror.oauthDpopKeyEnc) &&
		Boolean(mirror.did)
	);
}

function canAuthenticateOutbound(mirror: AtProtoMirrorRow): boolean {
	return hasOAuthOutboundCredentials(mirror) || Boolean(mirror.credentialsEnc);
}

const inFlightOAuthRefreshes = new Map<string, Promise<boolean>>();

async function createOutboundAtProtoClient(
	actorId: string,
	mirror: AtProtoMirrorRow
): Promise<{
	postXrpc: (
		xrpcMethod: string,
		buildBody: (repoDid: string) => Record<string, unknown>
	) => Promise<Response>;
} | null> {
	const safeOrigin = assertPublicHttpUrl(mirror.pdsUrl, 'PDS URL').origin;

	if (hasOAuthOutboundCredentials(mirror)) {
		let currentAccessTokenEnc = mirror.oauthAccessTokenEnc!;
		let accessToken = decryptMirrorSecret(currentAccessTokenEnc);
		const dpopKeyJwk = decryptMirrorSecret(mirror.oauthDpopKeyEnc!);
		let refreshToken = mirror.oauthRefreshTokenEnc
			? decryptMirrorSecret(mirror.oauthRefreshTokenEnc)
			: '';
		let tokenEndpoint = mirror.oauthTokenEndpoint || '';
		let dpopNonce = mirror.oauthDpopNonce || '';
		let asDpopNonce = mirror.oauthAsDpopNonce || '';
		let expiresAtMs = mirror.oauthTokenExpiresAt?.getTime() ?? 0;

		if (!accessToken || !dpopKeyJwk) {
			if (!mirror.credentialsEnc) return null;
		} else {
			const adoptLatestTokensFromDb = async (): Promise<boolean> => {
				const [latest] = await db.select().from(mirrors).where(eq(mirrors.id, mirror.id)).limit(1);
				if (!latest || latest.authMode !== 'oauth' || !latest.oauthAccessTokenEnc) {
					return false;
				}
				const latestAccess = decryptMirrorSecret(latest.oauthAccessTokenEnc);
				if (!latestAccess) return false;
				currentAccessTokenEnc = latest.oauthAccessTokenEnc;
				accessToken = latestAccess;
				refreshToken = latest.oauthRefreshTokenEnc
					? decryptMirrorSecret(latest.oauthRefreshTokenEnc)
					: '';
				tokenEndpoint = latest.oauthTokenEndpoint || tokenEndpoint;
				dpopNonce = latest.oauthDpopNonce || dpopNonce;
				asDpopNonce = latest.oauthAsDpopNonce || asDpopNonce;
				expiresAtMs = latest.oauthTokenExpiresAt?.getTime() ?? 0;
				return true;
			};

			const refreshOAuthSession = async (force = false): Promise<boolean> => {
				const staleAccessTokenEnc = currentAccessTokenEnc;
				let flight = inFlightOAuthRefreshes.get(mirror.id);
				if (!flight) {
					flight = (async (): Promise<boolean> => {
						const [latest] = await db
							.select()
							.from(mirrors)
							.where(eq(mirrors.id, mirror.id))
							.limit(1);
						if (!latest || latest.authMode !== 'oauth') return false;

						const dbTokenRotated = Boolean(
							latest.oauthAccessTokenEnc && latest.oauthAccessTokenEnc !== staleAccessTokenEnc
						);
						const dbTokenStillFresh = Boolean(
							!force &&
							latest.oauthAccessTokenEnc &&
							latest.oauthTokenExpiresAt &&
							latest.oauthTokenExpiresAt.getTime() > Date.now() + 30_000
						);
						if (dbTokenRotated || dbTokenStillFresh) {
							return true;
						}

						const latestRefreshToken = latest.oauthRefreshTokenEnc
							? decryptMirrorSecret(latest.oauthRefreshTokenEnc)
							: '';
						if (!latestRefreshToken) return false;

						let effectiveTokenEndpoint = latest.oauthTokenEndpoint || tokenEndpoint;
						if (!effectiveTokenEndpoint) {
							const server = await discoverAtProtoOAuthServer(mirror.pdsUrl);
							effectiveTokenEndpoint = server.tokenEndpoint;
						}
						const clientId = `${getPublicOrigin()}/oauth-client-metadata.json`;
						const latestAsNonce = latest.oauthAsDpopNonce || asDpopNonce || undefined;
						const refreshed = await refreshAtProtoOAuthToken({
							refreshToken: latestRefreshToken,
							dpopKeyJwk,
							tokenEndpoint: effectiveTokenEndpoint,
							clientId,
							dpopNonce: latestAsNonce
						});
						await db
							.update(mirrors)
							.set({
								oauthAccessTokenEnc: encryptMirrorSecret(refreshed.accessToken),
								oauthRefreshTokenEnc: refreshed.refreshToken
									? encryptMirrorSecret(refreshed.refreshToken)
									: null,
								oauthTokenEndpoint: effectiveTokenEndpoint,
								oauthTokenExpiresAt: refreshed.expiresAt,
								oauthAsDpopNonce: refreshed.dpopNonce || latestAsNonce || null
							})
							.where(eq(mirrors.id, mirror.id));
						return true;
					})().finally(() => {
						inFlightOAuthRefreshes.delete(mirror.id);
					});
					inFlightOAuthRefreshes.set(mirror.id, flight);
				}

				const ok = await flight;
				if (!ok) return false;
				return adoptLatestTokensFromDb();
			};

			const persistPdsNonce = async (nextNonce: string) => {
				if (nextNonce && nextNonce !== dpopNonce) {
					dpopNonce = nextNonce;
					await db
						.update(mirrors)
						.set({ oauthDpopNonce: nextNonce })
						.where(eq(mirrors.id, mirror.id));
				}
			};

			return {
				postXrpc: async (xrpcMethod, buildBody) => {
					if (expiresAtMs > 0 && expiresAtMs <= Date.now() + 30_000 && refreshToken) {
						await refreshOAuthSession(false);
					}

					const endpointUrl = `${safeOrigin}/xrpc/${xrpcMethod}`;
					const bodyJson = JSON.stringify(buildBody(mirror.did));

					let result = await dpopFetch(endpointUrl, {
						method: 'POST',
						privateJwkJson: dpopKeyJwk,
						accessToken,
						dpopNonce,
						headers: { 'Content-Type': 'application/json' },
						body: bodyJson,
						signal: AbortSignal.timeout(10000)
					});
					await persistPdsNonce(result.dpopNonce);

					if ((await isExpiredTokenResponse(result.response)) && refreshToken) {
						await result.response.body?.cancel().catch(() => {});
						const refreshed = await refreshOAuthSession(true);
						if (refreshed) {
							result = await dpopFetch(endpointUrl, {
								method: 'POST',
								privateJwkJson: dpopKeyJwk,
								accessToken,
								dpopNonce,
								headers: { 'Content-Type': 'application/json' },
								body: bodyJson,
								signal: AbortSignal.timeout(10000)
							});
							await persistPdsNonce(result.dpopNonce);
						}
					}

					return result.response;
				}
			};
		}
	}

	if (!mirror.credentialsEnc) return null;
	const appPassword = decryptMirrorSecret(mirror.credentialsEnc);
	if (!appPassword) return null;

	const identifier = mirror.handle || mirror.did;
	let session = await getOrCreateAtProtoSession(actorId, mirror.pdsUrl, identifier, appPassword);

	return {
		postXrpc: async (xrpcMethod, buildBody) => {
			const endpointUrl = `${safeOrigin}/xrpc/${xrpcMethod}`;
			let res = await safePublicFetch(
				endpointUrl,
				{
					method: 'POST',
					headers: {
						Authorization: `Bearer ${session.accessJwt}`,
						'Content-Type': 'application/json',
						'User-Agent': 'FediScrobble/0.4.0'
					},
					body: JSON.stringify(buildBody(session.did)),
					signal: AbortSignal.timeout(10000)
				},
				0
			);

			if (await isExpiredTokenResponse(res)) {
				session = await getOrCreateAtProtoSession(
					actorId,
					mirror.pdsUrl,
					identifier,
					appPassword,
					true
				);
				res = await safePublicFetch(
					endpointUrl,
					{
						method: 'POST',
						headers: {
							Authorization: `Bearer ${session.accessJwt}`,
							'Content-Type': 'application/json',
							'User-Agent': 'FediScrobble/0.4.0'
						},
						body: JSON.stringify(buildBody(session.did)),
						signal: AbortSignal.timeout(10000)
					},
					0
				);
			}

			return res;
		}
	};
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

	if (!mirror || !mirror.pdsUrl || !mirror.did || !canAuthenticateOutbound(mirror)) return;

	try {
		const client = await createOutboundAtProtoClient(payload.actorId, mirror);
		if (!client) return;

		const record = scrobbleToTealPlayRecord(payload);
		const res = await client.postXrpc('com.atproto.repo.createRecord', (repoDid) => ({
			repo: repoDid,
			collection: TEAL_PLAY_COLLECTION,
			record
		}));

		if (!res.ok) {
			throw new Error(`createRecord HTTP ${res.status}`);
		}

		const created = (await res.json().catch(() => null)) as { uri?: string } | null;
		if (created?.uri) {
			await db
				.update(scrobbles)
				.set({ atprotoUri: created.uri })
				.where(eq(scrobbles.id, payload.scrobbleId));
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

function parseAtProtoUriParts(atUri: string | null | undefined): {
	repo: string;
	collection: string;
	rkey: string;
} | null {
	if (!atUri || !atUri.startsWith('at://')) return null;
	const parts = atUri.slice('at://'.length).split('/');
	if (parts.length < 3) return null;
	const [repo, collection, rkey] = parts;
	if (!repo || !collection || !rkey) return null;
	return { repo, collection, rkey };
}

export async function updateAtProtoPlayRecord(payload: FederatedScrobblePayload): Promise<void> {
	if (payload.visibility !== 'public') return;
	const uris = [payload.atprotoUri, payload.atprotoAlphaUri].filter((u): u is string =>
		Boolean(u && u.startsWith('at://'))
	);
	if (uris.length === 0) return;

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

	if (!mirror || !mirror.pdsUrl || !canAuthenticateOutbound(mirror)) return;

	try {
		const client = await createOutboundAtProtoClient(payload.actorId, mirror);
		if (!client) return;

		for (const uri of uris) {
			const parts = parseAtProtoUriParts(uri);
			if (!parts) continue;
			const collection =
				parts.collection === TEAL_ALPHA_PLAY_COLLECTION
					? TEAL_ALPHA_PLAY_COLLECTION
					: TEAL_PLAY_COLLECTION;
			const record = scrobbleToTealPlayRecord(payload, undefined, collection);

			const res = await client.postXrpc('com.atproto.repo.putRecord', (repoDid) => ({
				repo: repoDid,
				collection: parts.collection,
				rkey: parts.rkey,
				record
			}));

			if (!res.ok) {
				throw new Error(`putRecord HTTP ${res.status}`);
			}
		}

		await db
			.update(mirrors)
			.set({ lastSyncAt: new Date(), lastError: null })
			.where(eq(mirrors.id, mirror.id));
	} catch (err) {
		await db
			.update(mirrors)
			.set({ lastError: err instanceof Error ? err.message : 'Outbound ATProto update failed' })
			.where(eq(mirrors.id, mirror.id));
	}
}

export async function deleteAtProtoPlayRecord(
	actorId: string,
	atprotoUri?: string | null,
	atprotoAlphaUri?: string | null
): Promise<void> {
	const uris = [atprotoUri, atprotoAlphaUri].filter((u): u is string =>
		Boolean(u && u.startsWith('at://'))
	);
	if (uris.length === 0) return;

	const [mirror] = await db
		.select()
		.from(mirrors)
		.where(
			and(
				eq(mirrors.actorId, actorId),
				eq(mirrors.provider, 'atproto'),
				eq(mirrors.enabled, true),
				eq(mirrors.syncOutbound, true)
			)
		)
		.limit(1);

	if (!mirror || !mirror.pdsUrl || !canAuthenticateOutbound(mirror)) return;

	try {
		const client = await createOutboundAtProtoClient(actorId, mirror);
		if (!client) return;

		for (const uri of uris) {
			const parts = parseAtProtoUriParts(uri);
			if (!parts) continue;

			const res = await client.postXrpc('com.atproto.repo.deleteRecord', (repoDid) => ({
				repo: repoDid,
				collection: parts.collection,
				rkey: parts.rkey
			}));

			if (!res.ok) {
				throw new Error(`deleteRecord HTTP ${res.status}`);
			}
		}

		await db
			.update(mirrors)
			.set({ lastSyncAt: new Date(), lastError: null })
			.where(eq(mirrors.id, mirror.id));
	} catch (err) {
		await db
			.update(mirrors)
			.set({ lastError: err instanceof Error ? err.message : 'Outbound ATProto delete failed' })
			.where(eq(mirrors.id, mirror.id));
	}
}

registerScrobbleMirrorHook(mirrorScrobbleToAtProto);
registerScrobbleEditMirrorHook(updateAtProtoPlayRecord);
registerScrobbleDeleteMirrorHook(async (params) => {
	await deleteAtProtoPlayRecord(params.actorId, params.atprotoUri, params.atprotoAlphaUri);
});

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

	const [localAcct] = await db
		.select({ defaultVisibility: localAccounts.defaultVisibility })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, actorId))
		.limit(1);
	const visibility = (localAcct?.defaultVisibility || 'public') as ScrobbleVisibility;

	const existingUriRows = await db
		.select({
			atprotoUri: scrobbles.atprotoUri,
			atprotoAlphaUri: scrobbles.atprotoAlphaUri
		})
		.from(scrobbles)
		.where(
			and(
				eq(scrobbles.actorId, actorId),
				or(isNotNull(scrobbles.atprotoUri), isNotNull(scrobbles.atprotoAlphaUri))
			)
		);
	const knownUris = new Set<string>();
	for (const row of existingUriRows) {
		if (row.atprotoUri) knownUris.add(row.atprotoUri);
		if (row.atprotoAlphaUri) knownUris.add(row.atprotoAlphaUri);
	}

	const records = await fetchAtProtoTealPlays(mirror.pdsUrl, mirror.did, 100, {
		maxPages: mirror.watermarkAt ? 5 : 20,
		knownUris
	});
	let imported = 0;
	let duplicates = 0;
	let latestTime = mirror.watermarkAt?.getTime() ?? 0;
	let newestPlay: ScrobbleInput | null = null;

	for (const rec of records) {
		const input = tealPlayRecordToScrobbleInput(rec.value, rec.uri, {
			visibility,
			skipFederation: true
		});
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
		await updateNowPlaying(actorId, {
			trackName: newestPlay.trackName,
			artistName: newestPlay.artistName,
			albumName: newestPlay.albumName,
			durationMs: newestPlay.durationMs,
			releaseMbid: newestPlay.releaseMbid,
			visibility
		});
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

async function syncSingleAtProtoFriendActor(
	friendActorId: string,
	did: string,
	pdsUrl: string
): Promise<{ imported: number; duplicates: number }> {
	const records = await fetchAtProtoTealPlays(pdsUrl, did, 30, { maxPages: 1 });
	let imported = 0;
	let duplicates = 0;
	let newestPlay: ScrobbleInput | null = null;

	for (const rec of records) {
		// Scope imported ATProto friends to 'unlisted' so they fill Listening Rooms without polluting local Club leaderboards
		const input = tealPlayRecordToScrobbleInput(rec.value, rec.uri, {
			visibility: 'unlisted',
			skipFederation: true
		});
		if (!input) continue;

		const res = await recordScrobble(friendActorId, input);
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
		await updateNowPlaying(friendActorId, {
			trackName: newestPlay.trackName,
			artistName: newestPlay.artistName,
			albumName: newestPlay.albumName,
			durationMs: newestPlay.durationMs,
			releaseMbid: newestPlay.releaseMbid,
			visibility: 'unlisted'
		});
	}

	return { imported, duplicates };
}

export async function importAtProtoFriendPlays(
	viewerActorId: string,
	rawFriendHandle: string
): Promise<{ friendHandle: string; did: string; imported: number; duplicates: number }> {
	// Always resolve authoritative PDS from the DID document for third-party friend imports
	const identity = await resolveAtProtoIdentity(rawFriendHandle);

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

	const { imported, duplicates } = await syncSingleAtProtoFriendActor(
		friendActor.id,
		identity.did,
		identity.pdsUrl
	);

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

	// Also refresh followed ATProto/teal.fm friends so Listening Rooms stay live
	const followedFriends = await db
		.selectDistinct({ id: actors.id, uri: actors.uri })
		.from(apFollows)
		.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
		.where(and(eq(apFollows.state, 'accepted'), sql`${actors.uri} LIKE 'at://did:%'`));

	for (const friend of followedFriends) {
		try {
			const did = friend.uri.slice('at://'.length).split('/')[0];
			const identity = await resolveAtProtoIdentity(did);
			await syncSingleAtProtoFriendActor(friend.id, identity.did, identity.pdsUrl);
			synced += 1;
		} catch {
			errors += 1;
		}
	}

	return { synced, errors };
}
