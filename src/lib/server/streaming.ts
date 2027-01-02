import { createHash, randomBytes } from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, mirrors } from './db/schema';
import { decryptSecret, decryptStrictSecret, encryptSecret } from './crypto';
import { fetchLastFmApiPage, LastFmRateLimitError } from './portability';
import {
	recordScrobblesBatch,
	updateNowPlaying,
	type ScrobbleInput,
	type ScrobbleVisibility
} from './scrobble';

export const STREAMING_PROVIDERS = ['spotify', 'lastfm', 'listenbrainz'] as const;
export type StreamingProvider = (typeof STREAMING_PROVIDERS)[number];

export const SPOTIFY_OAUTH_COOKIE_NAME = 'fs_spotify_oauth';
export const SPOTIFY_OAUTH_SCOPES = 'user-read-recently-played user-read-currently-playing';

const USER_AGENT = 'FediScrobble/0.4.0 (https://fediscrobble.app)';
const REQUEST_TIMEOUT_MS = 12_000;
const TOKEN_REFRESH_BUFFER_MS = 60_000;
const DEFAULT_STREAMING_POLL_CONCURRENCY = 8;
const MIN_STREAMING_POLL_CONCURRENCY = 1;
const MAX_STREAMING_POLL_CONCURRENCY = 32;
const MAX_TRANSIENT_BACKOFF_MS = 30 * 60 * 1000;
const MAX_AUTH_BACKOFF_MS = 6 * 60 * 60 * 1000;
const BASE_TRANSIENT_BACKOFF_MS = 60 * 1000;
const BASE_AUTH_BACKOFF_MS = 15 * 60 * 1000;

export function isStreamingProvider(value: unknown): value is StreamingProvider {
	return typeof value === 'string' && (STREAMING_PROVIDERS as readonly string[]).includes(value);
}

export function isSpotifyConfigured(): boolean {
	return Boolean(
		process.env.SPOTIFY_CLIENT_ID?.trim() && process.env.SPOTIFY_CLIENT_SECRET?.trim()
	);
}

export function hasServerLastFmApiKey(): boolean {
	return Boolean(process.env.LASTFM_API_KEY?.trim());
}

export function assertEncryptionConfiguredForCredentials(): void {
	if (process.env.NODE_ENV === 'production' && !process.env.ENCRYPTION_KEY?.trim()) {
		throw new Error(
			'ENCRYPTION_KEY must be set in production before storing streaming service credentials'
		);
	}
}

export class StreamingRateLimitError extends Error {
	readonly retryAfterSeconds: number;

	constructor(message: string, retryAfterSeconds = 60) {
		super(message);
		this.name = 'StreamingRateLimitError';
		this.retryAfterSeconds = Math.max(1, Math.floor(retryAfterSeconds));
	}
}

export class StreamingAuthError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'StreamingAuthError';
	}
}

export interface LastFmCredentials {
	provider: 'lastfm';
	username: string;
	apiKey?: string;
}

export interface ListenBrainzCredentials {
	provider: 'listenbrainz';
	username: string;
	userToken?: string;
}

export interface SpotifyCredentials {
	provider: 'spotify';
	accessToken: string;
	refreshToken: string;
	expiresAt: number; // epoch ms
	scope?: string;
	accountName?: string;
}

export type StreamingCredentials = LastFmCredentials | ListenBrainzCredentials | SpotifyCredentials;

export interface StreamingNowPlaying {
	trackName: string;
	artistName: string;
	albumName?: string;
	durationMs?: number | null;
	releaseMbid?: string | null;
}

export interface StreamingPollContext {
	actorId: string;
	mirrorId: string;
	handle: string;
	credentials: StreamingCredentials;
	watermarkAt: Date | null;
	visibility: ScrobbleVisibility;
}

export interface StreamingPollResult {
	listens: ScrobbleInput[];
	nowPlaying: StreamingNowPlaying | null;
	latestWatermarkMs: number | null;
	updatedCredentials?: StreamingCredentials;
}

export interface StreamingConnector {
	readonly provider: StreamingProvider;
	poll(ctx: StreamingPollContext): Promise<StreamingPollResult>;
}

export interface StreamingMirrorDto {
	id: string;
	provider: StreamingProvider;
	handle: string;
	enabled: boolean;
	syncInbound: boolean;
	hasCredentials: boolean;
	lastSyncAt: string | null;
	watermarkAt: string | null;
	lastError: string | null;
	needsReconnect: boolean;
}

export interface StreamingSyncResult {
	provider: StreamingProvider;
	fetched: number;
	imported: number;
	duplicates: number;
	nowPlayingUpdated: boolean;
	watermarkAt: string | null;
	lastSyncAt: string;
}

export interface StreamingPollPassSummary {
	checked: number;
	synced: number;
	skippedBackoff: number;
	errors: number;
}

interface MirrorBackoffEntry {
	nextAttemptAt: number;
	consecutiveFailures: number;
}

const mirrorBackoffState = new Map<string, MirrorBackoffEntry>();
const inFlightMirrorSyncs = new Map<string, Promise<StreamingSyncResult>>();

export function clearStreamingMirrorBackoff(mirrorId: string): void {
	mirrorBackoffState.delete(mirrorId);
}

export function getStreamingMirrorBackoff(mirrorId: string): MirrorBackoffEntry | null {
	return mirrorBackoffState.get(mirrorId) ?? null;
}

export function resetStreamingPollerState(): void {
	mirrorBackoffState.clear();
	inFlightMirrorSyncs.clear();
}

export function encryptStreamingCredentials(credentials: StreamingCredentials): string {
	assertEncryptionConfiguredForCredentials();
	return encryptSecret(JSON.stringify(credentials));
}

export function decryptStreamingCredentials<T extends StreamingCredentials = StreamingCredentials>(
	encoded: string
): T | null {
	if (!encoded) return null;
	try {
		const plaintext = decryptSecret(encoded);
		if (!plaintext) return null;
		const parsed = JSON.parse(plaintext) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return null;
		}
		return parsed as T;
	} catch {
		return null;
	}
}

function parseRetryAfterSeconds(headers: Headers, fallbackSeconds = 60): number {
	const raw = headers.get('retry-after') || headers.get('x-ratelimit-reset-in') || '';
	if (!raw.trim()) return fallbackSeconds;

	const asInt = Number.parseInt(raw.trim(), 10);
	if (Number.isFinite(asInt) && asInt > 0) {
		return asInt;
	}

	const asDateMs = Date.parse(raw);
	if (Number.isFinite(asDateMs)) {
		const deltaSec = Math.ceil((asDateMs - Date.now()) / 1000);
		if (deltaSec > 0) return deltaSec;
	}

	return fallbackSeconds;
}

function isAuthErrorMessage(message: string | null | undefined): boolean {
	if (!message) return false;
	const lower = message.toLowerCase();
	return (
		lower.includes('reconnect') ||
		lower.includes('revoked') ||
		lower.includes('expired') ||
		lower.includes('invalid_grant') ||
		lower.includes('invalid api key') ||
		lower.includes('unauthorized')
	);
}

export function serializeStreamingMirror(row: typeof mirrors.$inferSelect): StreamingMirrorDto {
	const provider = row.provider as StreamingProvider;
	return {
		id: row.id,
		provider,
		handle: row.handle,
		enabled: row.enabled,
		syncInbound: row.syncInbound,
		hasCredentials: Boolean(row.credentialsEnc),
		lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
		watermarkAt: row.watermarkAt ? row.watermarkAt.toISOString() : null,
		lastError: row.lastError ?? null,
		needsReconnect: isAuthErrorMessage(row.lastError)
	};
}

// ---------------------------------------------------------------------------
// Spotify OAuth 2.0 PKCE helpers
// ---------------------------------------------------------------------------

export interface SpotifyOAuthCookiePayload {
	state: string;
	codeVerifier: string;
	actorId: string;
	redirectUri: string;
	createdAt: number;
}

function toBase64Url(buf: Buffer): string {
	return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function createSpotifyAuthFlow(params: { actorId: string; redirectUri: string }): {
	state: string;
	codeVerifier: string;
	codeChallenge: string;
	authorizeUrl: string;
	encryptedCookie: string;
} {
	assertEncryptionConfiguredForCredentials();
	const clientId = process.env.SPOTIFY_CLIENT_ID?.trim();
	const clientSecret = process.env.SPOTIFY_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) {
		throw new Error('Spotify OAuth is not configured on this server');
	}

	const state = toBase64Url(randomBytes(32));
	const codeVerifier = toBase64Url(randomBytes(32));
	const codeChallenge = toBase64Url(createHash('sha256').update(codeVerifier).digest());

	const authorizeUrl = new URL('https://accounts.spotify.com/authorize');
	authorizeUrl.searchParams.set('response_type', 'code');
	authorizeUrl.searchParams.set('client_id', clientId);
	authorizeUrl.searchParams.set('scope', SPOTIFY_OAUTH_SCOPES);
	authorizeUrl.searchParams.set('redirect_uri', params.redirectUri);
	authorizeUrl.searchParams.set('state', state);
	authorizeUrl.searchParams.set('code_challenge_method', 'S256');
	authorizeUrl.searchParams.set('code_challenge', codeChallenge);

	const payload: SpotifyOAuthCookiePayload = {
		state,
		codeVerifier,
		actorId: params.actorId,
		redirectUri: params.redirectUri,
		createdAt: Date.now()
	};

	return {
		state,
		codeVerifier,
		codeChallenge,
		authorizeUrl: authorizeUrl.href,
		encryptedCookie: encryptSecret(JSON.stringify(payload))
	};
}

export function parseSpotifyOAuthCookie(raw: string | undefined): SpotifyOAuthCookiePayload | null {
	if (!raw) return null;
	try {
		const decrypted = decryptStrictSecret(raw);
		const parsed = JSON.parse(decrypted) as Partial<SpotifyOAuthCookiePayload>;
		if (
			!parsed ||
			typeof parsed !== 'object' ||
			typeof parsed.state !== 'string' ||
			typeof parsed.codeVerifier !== 'string' ||
			typeof parsed.actorId !== 'string' ||
			typeof parsed.redirectUri !== 'string' ||
			typeof parsed.createdAt !== 'number' ||
			!Number.isFinite(parsed.createdAt)
		) {
			return null;
		}
		// Reject cookies older than 10 minutes
		if (Date.now() - parsed.createdAt > 10 * 60 * 1000) {
			return null;
		}
		return parsed as SpotifyOAuthCookiePayload;
	} catch {
		return null;
	}
}

export async function exchangeSpotifyAuthCode(params: {
	code: string;
	codeVerifier: string;
	redirectUri: string;
}): Promise<{
	accessToken: string;
	refreshToken: string;
	expiresAt: number;
	scope: string;
}> {
	const clientId = process.env.SPOTIFY_CLIENT_ID?.trim();
	const clientSecret = process.env.SPOTIFY_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) {
		throw new Error('Spotify OAuth is not configured on this server');
	}

	const form = new URLSearchParams({
		grant_type: 'authorization_code',
		code: params.code,
		redirect_uri: params.redirectUri,
		client_id: clientId,
		client_secret: clientSecret,
		code_verifier: params.codeVerifier
	});

	const res = await fetch('https://accounts.spotify.com/api/token', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded',
			'User-Agent': USER_AGENT
		},
		body: form.toString(),
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	});

	if (res.status === 429) {
		throw new StreamingRateLimitError(
			'Spotify token endpoint rate limited',
			parseRetryAfterSeconds(res.headers, 30)
		);
	}

	const data = (await res.json().catch(() => ({}))) as {
		access_token?: string;
		refresh_token?: string;
		expires_in?: number;
		scope?: string;
		error?: string;
		error_description?: string;
	};

	if (!res.ok || !data.access_token || !data.refresh_token) {
		throw new Error(
			data.error_description || data.error || `Spotify token exchange failed (HTTP ${res.status})`
		);
	}

	const expiresInSec =
		typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 3600;

	return {
		accessToken: data.access_token,
		refreshToken: data.refresh_token,
		expiresAt: Date.now() + expiresInSec * 1000,
		scope: data.scope || SPOTIFY_OAUTH_SCOPES
	};
}

export async function refreshSpotifyAccessToken(refreshToken: string): Promise<{
	accessToken: string;
	refreshToken: string;
	expiresAt: number;
	scope?: string;
}> {
	const clientId = process.env.SPOTIFY_CLIENT_ID?.trim();
	const clientSecret = process.env.SPOTIFY_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) {
		throw new Error('Spotify OAuth is not configured on this server');
	}

	const form = new URLSearchParams({
		grant_type: 'refresh_token',
		refresh_token: refreshToken,
		client_id: clientId,
		client_secret: clientSecret
	});

	const res = await fetch('https://accounts.spotify.com/api/token', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded',
			'User-Agent': USER_AGENT
		},
		body: form.toString(),
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	});

	if (res.status === 429) {
		throw new StreamingRateLimitError(
			'Spotify token refresh rate limited',
			parseRetryAfterSeconds(res.headers, 30)
		);
	}

	const data = (await res.json().catch(() => ({}))) as {
		access_token?: string;
		refresh_token?: string;
		expires_in?: number;
		scope?: string;
		error?: string;
		error_description?: string;
	};

	if (res.status === 400 || res.status === 401) {
		if (data.error === 'invalid_grant' || res.status === 401) {
			throw new StreamingAuthError(
				'Spotify authorization expired or was revoked. Please reconnect Spotify.'
			);
		}
	}

	if (!res.ok || !data.access_token) {
		throw new Error(
			data.error_description || data.error || `Spotify token refresh failed (HTTP ${res.status})`
		);
	}

	const expiresInSec =
		typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 3600;

	return {
		accessToken: data.access_token,
		refreshToken: data.refresh_token?.trim() || refreshToken,
		expiresAt: Date.now() + expiresInSec * 1000,
		scope: data.scope
	};
}

export async function fetchSpotifyUserProfile(accessToken: string): Promise<{
	id: string;
	displayName: string;
}> {
	const res = await fetch('https://api.spotify.com/v1/me', {
		headers: {
			Authorization: `Bearer ${accessToken}`,
			'User-Agent': USER_AGENT
		},
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	});

	if (!res.ok) {
		throw new Error(`Failed to fetch Spotify profile (HTTP ${res.status})`);
	}

	const data = (await res.json()) as { id?: string; display_name?: string | null };
	const id = data.id?.trim() || '';
	const displayName = data.display_name?.trim() || id || 'spotify';
	return { id, displayName };
}

// ---------------------------------------------------------------------------
// Connector 1: Last.fm
// ---------------------------------------------------------------------------

export const lastFmConnector: StreamingConnector = {
	provider: 'lastfm',
	async poll(ctx: StreamingPollContext): Promise<StreamingPollResult> {
		const creds = ctx.credentials as LastFmCredentials;
		const username = (creds.username || ctx.handle).trim();
		const apiKey = (creds.apiKey?.trim() || process.env.LASTFM_API_KEY?.trim() || '').trim();
		if (!username) {
			throw new StreamingAuthError('Last.fm username is missing. Please reconnect Last.fm.');
		}
		if (!apiKey) {
			throw new StreamingAuthError(
				'Last.fm API key is missing. Add an API key or configure LASTFM_API_KEY on the server.'
			);
		}

		const fromSec = ctx.watermarkAt ? Math.floor(ctx.watermarkAt.getTime() / 1000) + 1 : undefined;
		const isIncremental = ctx.watermarkAt !== null;
		const pageLimit = isIncremental ? 200 : 50;

		const fetchPage = async (page: number) => {
			try {
				return await fetchLastFmApiPage({
					username,
					apiKey,
					page,
					limit: pageLimit,
					from: fromSec
				});
			} catch (err) {
				if (err instanceof LastFmRateLimitError) {
					throw new StreamingRateLimitError(err.message, err.retryAfterSeconds);
				}
				const msg = err instanceof Error ? err.message : String(err);
				if (
					msg.toLowerCase().includes('invalid api key') ||
					msg.toLowerCase().includes('suspended api key') ||
					msg.toLowerCase().includes('invalid session key')
				) {
					throw new StreamingAuthError(
						`Last.fm authentication failed (${msg}). Please reconnect Last.fm.`
					);
				}
				throw err;
			}
		};

		const page1 = await fetchPage(1);
		const pagesToProcess = [page1];

		if (isIncremental && page1.totalPages > 1) {
			const startPage = page1.totalPages;
			const endPage = Math.max(1, page1.totalPages - 9);
			pagesToProcess.length = 0;
			for (let p = startPage; p >= endPage; p -= 1) {
				pagesToProcess.push(p === 1 ? page1 : await fetchPage(p));
			}
		}

		const listens: ScrobbleInput[] = [];
		let latestWatermarkMs: number | null = null;

		for (const pageResult of pagesToProcess) {
			for (const entry of pageResult.entries) {
				const ts = entry.listenedAt.getTime();
				if (ctx.watermarkAt && ts <= ctx.watermarkAt.getTime()) {
					continue;
				}
				listens.push({
					trackName: entry.trackName,
					artistName: entry.artistName,
					albumName: entry.albumName,
					listenedAt: entry.listenedAt,
					releaseMbid: entry.releaseMbid ?? null,
					recordingMbid: entry.recordingMbid ?? null,
					source: 'lastfm',
					mediaPlayer: 'Last.fm',
					visibility: ctx.visibility
				});
				if (latestWatermarkMs === null || ts > latestWatermarkMs) {
					latestWatermarkMs = ts;
				}
			}
		}

		const nowPlaying: StreamingNowPlaying | null = page1.nowPlaying
			? {
					trackName: page1.nowPlaying.trackName,
					artistName: page1.nowPlaying.artistName,
					albumName: page1.nowPlaying.albumName,
					releaseMbid: page1.nowPlaying.releaseMbid ?? null
				}
			: null;

		return {
			listens,
			nowPlaying,
			latestWatermarkMs
		};
	}
};

// ---------------------------------------------------------------------------
// Connector 2: ListenBrainz
// ---------------------------------------------------------------------------

interface ListenBrainzTrackMeta {
	track_name?: string;
	artist_name?: string;
	release_name?: string;
	additional_info?: {
		duration_ms?: number;
		duration?: number;
		release_mbid?: string;
		recording_mbid?: string;
		isrc?: string;
		media_player?: string;
		origin_url?: string;
	};
	mbid_mapping?: {
		recording_mbid?: string;
		release_mbid?: string;
	};
}

interface ListenBrainzListensResponse {
	payload?: {
		playing_now?: boolean;
		listens?: Array<{
			listened_at?: number;
			playing_now?: boolean;
			track_metadata?: ListenBrainzTrackMeta;
		}>;
	};
}

export const listenBrainzConnector: StreamingConnector = {
	provider: 'listenbrainz',
	async poll(ctx: StreamingPollContext): Promise<StreamingPollResult> {
		const creds = ctx.credentials as ListenBrainzCredentials;
		const username = (creds.username || ctx.handle).trim();
		if (!username) {
			throw new StreamingAuthError(
				'ListenBrainz username is missing. Please reconnect ListenBrainz.'
			);
		}

		const headers: Record<string, string> = {
			'User-Agent': USER_AGENT,
			Accept: 'application/json'
		};
		if (creds.userToken?.trim()) {
			headers.Authorization = `Token ${creds.userToken.trim()}`;
		}

		const listensUrl = new URL(
			`https://api.listenbrainz.org/1/user/${encodeURIComponent(username)}/listens`
		);
		listensUrl.searchParams.set('count', '50');
		if (ctx.watermarkAt) {
			listensUrl.searchParams.set('min_ts', String(Math.floor(ctx.watermarkAt.getTime() / 1000)));
		}

		const npUrl = `https://api.listenbrainz.org/1/user/${encodeURIComponent(username)}/playing-now`;
		const listensFetch = fetch(listensUrl.href, {
			headers,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
		const npFetch = fetch(npUrl, {
			headers,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});

		const [listensSettled, npSettled] = await Promise.allSettled([listensFetch, npFetch]);
		const cancelUnusedPlayingNowBody = () => {
			if (npSettled.status === 'fulfilled') {
				void npSettled.value.body?.cancel().catch(() => {});
			}
		};

		if (listensSettled.status === 'rejected') {
			cancelUnusedPlayingNowBody();
			throw listensSettled.reason;
		}

		const listensRes = listensSettled.value;
		if (listensRes.status === 429) {
			cancelUnusedPlayingNowBody();
			throw new StreamingRateLimitError(
				'ListenBrainz API rate limit exceeded',
				parseRetryAfterSeconds(listensRes.headers, 30)
			);
		}
		if (listensRes.status === 401 || listensRes.status === 403) {
			cancelUnusedPlayingNowBody();
			throw new StreamingAuthError(
				'ListenBrainz token is invalid or unauthorized. Please reconnect ListenBrainz.'
			);
		}
		if (listensRes.status === 404) {
			cancelUnusedPlayingNowBody();
			throw new Error(`ListenBrainz user "${username}" was not found`);
		}
		if (!listensRes.ok) {
			cancelUnusedPlayingNowBody();
			throw new Error(`ListenBrainz API returned HTTP ${listensRes.status}`);
		}

		const listensData = (await listensRes.json()) as ListenBrainzListensResponse;
		const rawListens = listensData.payload?.listens ?? [];

		const listens: ScrobbleInput[] = [];
		let latestWatermarkMs: number | null = null;

		for (const item of rawListens) {
			const meta = item.track_metadata;
			const trackName = meta?.track_name?.trim() || '';
			const artistName = meta?.artist_name?.trim() || '';
			const listenedAtSec =
				typeof item.listened_at === 'number' && Number.isFinite(item.listened_at)
					? item.listened_at
					: null;
			if (!trackName || !artistName || !listenedAtSec || listenedAtSec <= 0) {
				continue;
			}

			const listenedAtMs = Math.floor(listenedAtSec * 1000);
			if (ctx.watermarkAt && listenedAtMs <= ctx.watermarkAt.getTime()) {
				continue;
			}

			const info = meta?.additional_info;
			const durationMs =
				typeof info?.duration_ms === 'number' && info.duration_ms > 0
					? Math.floor(info.duration_ms)
					: typeof info?.duration === 'number' && info.duration > 0
						? Math.floor(info.duration * 1000)
						: null;

			listens.push({
				trackName,
				artistName,
				albumName: meta?.release_name?.trim() || '',
				durationMs,
				releaseMbid: info?.release_mbid?.trim() || meta?.mbid_mapping?.release_mbid?.trim() || null,
				recordingMbid:
					info?.recording_mbid?.trim() || meta?.mbid_mapping?.recording_mbid?.trim() || null,
				isrc: info?.isrc?.trim() || null,
				originUrl: info?.origin_url?.trim() || null,
				mediaPlayer: info?.media_player?.trim() || 'ListenBrainz',
				listenedAt: new Date(listenedAtMs),
				source: 'listenbrainz',
				visibility: ctx.visibility
			});

			if (latestWatermarkMs === null || listenedAtMs > latestWatermarkMs) {
				latestWatermarkMs = listenedAtMs;
			}
		}

		// Process playing-now response fetched concurrently above
		if (npSettled.status === 'rejected') {
			throw npSettled.reason;
		}
		const npRes = npSettled.value;
		let nowPlaying: StreamingNowPlaying | null = null;

		if (npRes.status === 429) {
			throw new StreamingRateLimitError(
				'ListenBrainz playing-now rate limit exceeded',
				parseRetryAfterSeconds(npRes.headers, 30)
			);
		}
		if (npRes.ok) {
			const npData = (await npRes.json().catch(() => null)) as ListenBrainzListensResponse | null;
			const first = npData?.payload?.playing_now ? npData.payload.listens?.[0] : undefined;
			const meta = first?.track_metadata;
			const trackName = meta?.track_name?.trim() || '';
			const artistName = meta?.artist_name?.trim() || '';
			if (trackName && artistName) {
				const info = meta?.additional_info;
				const durationMs =
					typeof info?.duration_ms === 'number' && info.duration_ms > 0
						? Math.floor(info.duration_ms)
						: typeof info?.duration === 'number' && info.duration > 0
							? Math.floor(info.duration * 1000)
							: null;
				nowPlaying = {
					trackName,
					artistName,
					albumName: meta?.release_name?.trim() || '',
					durationMs,
					releaseMbid:
						info?.release_mbid?.trim() || meta?.mbid_mapping?.release_mbid?.trim() || null
				};
			}
		}

		return {
			listens,
			nowPlaying,
			latestWatermarkMs
		};
	}
};

// ---------------------------------------------------------------------------
// Connector 3: Spotify
// ---------------------------------------------------------------------------

interface SpotifyTrackObject {
	name?: string;
	duration_ms?: number;
	artists?: Array<{ name?: string }>;
	album?: { name?: string; artists?: Array<{ name?: string }> };
	external_ids?: { isrc?: string };
	external_urls?: { spotify?: string };
}

interface SpotifyRecentlyPlayedResponse {
	items?: Array<{
		played_at?: string;
		track?: SpotifyTrackObject;
	}>;
}

interface SpotifyCurrentlyPlayingResponse {
	is_playing?: boolean;
	currently_playing_type?: string;
	item?: SpotifyTrackObject | null;
}

export const spotifyConnector: StreamingConnector = {
	provider: 'spotify',
	async poll(ctx: StreamingPollContext): Promise<StreamingPollResult> {
		let creds = { ...(ctx.credentials as SpotifyCredentials) };
		if (!creds.refreshToken) {
			throw new StreamingAuthError(
				'Spotify credentials are missing or incomplete. Please reconnect Spotify.'
			);
		}

		let credentialsUpdated = false;
		let inFlightRefresh: Promise<void> | null = null;
		const ensureFreshToken = async (forceRefresh = false, failedAccessToken?: string) => {
			if (inFlightRefresh) {
				await inFlightRefresh;
				return;
			}
			if (
				forceRefresh &&
				failedAccessToken !== undefined &&
				creds.accessToken !== failedAccessToken
			) {
				return;
			}
			if (
				!forceRefresh &&
				creds.accessToken &&
				creds.expiresAt > Date.now() + TOKEN_REFRESH_BUFFER_MS
			) {
				return;
			}
			const refreshPromise = (async () => {
				const refreshed = await refreshSpotifyAccessToken(creds.refreshToken);
				creds = {
					...creds,
					accessToken: refreshed.accessToken,
					refreshToken: refreshed.refreshToken,
					expiresAt: refreshed.expiresAt,
					scope: refreshed.scope ?? creds.scope
				};
				credentialsUpdated = true;
			})().finally(() => {
				if (inFlightRefresh === refreshPromise) {
					inFlightRefresh = null;
				}
			});
			inFlightRefresh = refreshPromise;
			await refreshPromise;
		};

		await ensureFreshToken(false);

		const fetchSpotifyWithRetry = async (url: string): Promise<Response> => {
			const tokenUsed = creds.accessToken;
			let res = await fetch(url, {
				headers: {
					Authorization: `Bearer ${tokenUsed}`,
					'User-Agent': USER_AGENT
				},
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			});

			if (res.status === 401) {
				await ensureFreshToken(true, tokenUsed);
				res = await fetch(url, {
					headers: {
						Authorization: `Bearer ${creds.accessToken}`,
						'User-Agent': USER_AGENT
					},
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
				});
			}

			if (res.status === 429) {
				throw new StreamingRateLimitError(
					'Spotify API rate limit exceeded',
					parseRetryAfterSeconds(res.headers, 30)
				);
			}

			if (res.status === 401 || res.status === 403) {
				throw new StreamingAuthError(
					'Spotify authorization expired or was revoked. Please reconnect Spotify.'
				);
			}

			return res;
		};

		const recentUrl = new URL('https://api.spotify.com/v1/me/player/recently-played');
		recentUrl.searchParams.set('limit', '50');
		if (ctx.watermarkAt) {
			recentUrl.searchParams.set('after', String(ctx.watermarkAt.getTime()));
		}

		const [recentSettled, cpSettled] = await Promise.allSettled([
			fetchSpotifyWithRetry(recentUrl.href),
			fetchSpotifyWithRetry('https://api.spotify.com/v1/me/player/currently-playing')
		]);
		const cancelUnusedCurrentlyPlayingBody = () => {
			if (cpSettled.status === 'fulfilled') {
				void cpSettled.value.body?.cancel().catch(() => {});
			}
		};

		if (recentSettled.status === 'rejected') {
			cancelUnusedCurrentlyPlayingBody();
			throw recentSettled.reason;
		}
		const recentRes = recentSettled.value;
		if (!recentRes.ok) {
			cancelUnusedCurrentlyPlayingBody();
			throw new Error(`Spotify recently-played returned HTTP ${recentRes.status}`);
		}

		const recentData = (await recentRes.json()) as SpotifyRecentlyPlayedResponse;
		const listens: ScrobbleInput[] = [];
		let latestWatermarkMs: number | null = null;

		for (const item of recentData.items ?? []) {
			const track = item.track;
			const trackName = track?.name?.trim() || '';
			const artistName = (track?.artists ?? [])
				.map((a) => a.name?.trim() || '')
				.filter(Boolean)
				.join(', ');
			const playedAtMs = item.played_at ? Date.parse(item.played_at) : NaN;
			if (!trackName || !artistName || !Number.isFinite(playedAtMs)) {
				continue;
			}
			if (ctx.watermarkAt && playedAtMs <= ctx.watermarkAt.getTime()) {
				continue;
			}

			const albumArtist = (track?.album?.artists ?? [])
				.map((a) => a.name?.trim() || '')
				.filter(Boolean)
				.join(', ');

			listens.push({
				trackName,
				artistName,
				albumName: track?.album?.name?.trim() || '',
				...(albumArtist ? { albumArtist } : {}),
				durationMs:
					typeof track?.duration_ms === 'number' && track.duration_ms > 0
						? Math.floor(track.duration_ms)
						: null,
				isrc: track?.external_ids?.isrc?.trim() || null,
				originUrl: track?.external_urls?.spotify?.trim() || null,
				mediaPlayer: 'Spotify',
				listenedAt: new Date(playedAtMs),
				source: 'spotify',
				visibility: ctx.visibility
			});

			if (latestWatermarkMs === null || playedAtMs > latestWatermarkMs) {
				latestWatermarkMs = playedAtMs;
			}
		}

		if (cpSettled.status === 'rejected') {
			throw cpSettled.reason;
		}
		const cpRes = cpSettled.value;
		let nowPlaying: StreamingNowPlaying | null = null;
		if (cpRes.status === 200) {
			const cpData = (await cpRes
				.json()
				.catch(() => null)) as SpotifyCurrentlyPlayingResponse | null;
			if (cpData?.is_playing && cpData.item && cpData.currently_playing_type === 'track') {
				const trackName = cpData.item.name?.trim() || '';
				const artistName = (cpData.item.artists ?? [])
					.map((a) => a.name?.trim() || '')
					.filter(Boolean)
					.join(', ');
				if (trackName && artistName) {
					nowPlaying = {
						trackName,
						artistName,
						albumName: cpData.item.album?.name?.trim() || '',
						durationMs:
							typeof cpData.item.duration_ms === 'number' && cpData.item.duration_ms > 0
								? Math.floor(cpData.item.duration_ms)
								: null
					};
				}
			}
		}

		return {
			listens,
			nowPlaying,
			latestWatermarkMs,
			...(credentialsUpdated ? { updatedCredentials: creds } : {})
		};
	}
};

const CONNECTORS: Record<StreamingProvider, StreamingConnector> = {
	lastfm: lastFmConnector,
	listenbrainz: listenBrainzConnector,
	spotify: spotifyConnector
};

export function getStreamingConnector(provider: StreamingProvider): StreamingConnector {
	return CONNECTORS[provider];
}

// ---------------------------------------------------------------------------
// Ingestion, backoff, and background polling pass
// ---------------------------------------------------------------------------

function recordMirrorFailureBackoff(mirrorId: string, err: unknown, nowMs = Date.now()): void {
	const prev = mirrorBackoffState.get(mirrorId);
	const failures = (prev?.consecutiveFailures ?? 0) + 1;

	let delayMs: number;
	if (err instanceof StreamingRateLimitError) {
		delayMs = Math.max(5_000, err.retryAfterSeconds * 1000);
	} else if (err instanceof StreamingAuthError) {
		delayMs = Math.min(MAX_AUTH_BACKOFF_MS, BASE_AUTH_BACKOFF_MS * 2 ** (failures - 1));
	} else {
		delayMs = Math.min(MAX_TRANSIENT_BACKOFF_MS, BASE_TRANSIENT_BACKOFF_MS * 2 ** (failures - 1));
	}

	mirrorBackoffState.set(mirrorId, {
		nextAttemptAt: nowMs + delayMs,
		consecutiveFailures: failures
	});
}

interface PreloadedStreamingMirrorContext {
	mirror: typeof mirrors.$inferSelect;
	defaultVisibility: string | null;
}

interface InternalSyncActorStreamingMirrorOptions {
	manual?: boolean;
	now?: Date;
	preloaded?: PreloadedStreamingMirrorContext;
}

function syncActorStreamingMirrorInternal(
	actorId: string,
	provider: StreamingProvider,
	options?: InternalSyncActorStreamingMirrorOptions
): Promise<StreamingSyncResult> {
	const syncKey = `${actorId}:${provider}`;
	const existing = inFlightMirrorSyncs.get(syncKey);
	if (existing) {
		return existing;
	}

	const promise = executeSyncActorStreamingMirror(actorId, provider, options).finally(() => {
		if (inFlightMirrorSyncs.get(syncKey) === promise) {
			inFlightMirrorSyncs.delete(syncKey);
		}
	});
	inFlightMirrorSyncs.set(syncKey, promise);
	return promise;
}

export function syncActorStreamingMirror(
	actorId: string,
	provider: StreamingProvider,
	options?: {
		manual?: boolean;
		now?: Date;
	}
): Promise<StreamingSyncResult> {
	return syncActorStreamingMirrorInternal(actorId, provider, options);
}

const INITIAL_SEED_QUIET_AGE_MS = 15 * 60 * 1000;

async function executeSyncActorStreamingMirror(
	actorId: string,
	provider: StreamingProvider,
	options?: InternalSyncActorStreamingMirrorOptions
): Promise<StreamingSyncResult> {
	let mirror = options?.preloaded?.mirror;
	if (!mirror) {
		const [loadedMirror] = await db
			.select()
			.from(mirrors)
			.where(and(eq(mirrors.actorId, actorId), eq(mirrors.provider, provider)))
			.limit(1);
		mirror = loadedMirror;
	}

	if (!mirror) {
		throw new Error(`No ${provider} streaming connection configured`);
	}

	if (!options?.manual && (!mirror.enabled || !mirror.syncInbound)) {
		throw new Error(`${provider} streaming sync is disabled`);
	}

	if (options?.manual) {
		clearStreamingMirrorBackoff(mirror.id);
	}

	let defaultVisibility = options?.preloaded ? options.preloaded.defaultVisibility : undefined;
	if (defaultVisibility === undefined) {
		const [localAcct] = await db
			.select({ defaultVisibility: localAccounts.defaultVisibility })
			.from(localAccounts)
			.where(eq(localAccounts.actorId, actorId))
			.limit(1);
		defaultVisibility = localAcct?.defaultVisibility ?? null;
	}
	const visibility = (defaultVisibility || 'public') as ScrobbleVisibility;

	const credentials = decryptStreamingCredentials(mirror.credentialsEnc);
	if (!credentials) {
		const authErr = new StreamingAuthError(
			`Stored credentials for ${provider} could not be read. Please reconnect.`
		);
		await db.update(mirrors).set({ lastError: authErr.message }).where(eq(mirrors.id, mirror.id));
		recordMirrorFailureBackoff(mirror.id, authErr, options?.now?.getTime());
		throw authErr;
	}

	const connector = getStreamingConnector(provider);

	try {
		const pollResult = await connector.poll({
			actorId,
			mirrorId: mirror.id,
			handle: mirror.handle,
			credentials,
			watermarkAt: mirror.watermarkAt,
			visibility
		});

		// Persist refreshed OAuth tokens immediately if they rotated
		if (pollResult.updatedCredentials) {
			await db
				.update(mirrors)
				.set({
					credentialsEnc: encryptStreamingCredentials(pollResult.updatedCredentials)
				})
				.where(eq(mirrors.id, mirror.id));
		}

		// Sort listens chronologically (oldest -> newest) before batch ingestion.
		// On initial seed sync (no watermark yet), keep plays older than 15 minutes quiet
		// so connecting an account never floods followers/relays/live SSE.
		const isInitialSeedSync = mirror.watermarkAt === null;
		const nowMs = (options?.now ?? new Date()).getTime();
		const sortedListens = [...pollResult.listens]
			.sort((a, b) => (a.listenedAt?.getTime() ?? 0) - (b.listenedAt?.getTime() ?? 0))
			.map((listen) => {
				if (
					isInitialSeedSync &&
					listen.listenedAt &&
					nowMs - listen.listenedAt.getTime() > INITIAL_SEED_QUIET_AGE_MS
				) {
					return { ...listen, skipFederation: true, skipStream: true };
				}
				return listen;
			});

		// Commit plays to SQLite BEFORE advancing watermarkAt
		const batchResult = await recordScrobblesBatch(actorId, sortedListens);

		let nowPlayingUpdated = false;
		if (pollResult.nowPlaying) {
			await updateNowPlaying(actorId, {
				trackName: pollResult.nowPlaying.trackName,
				artistName: pollResult.nowPlaying.artistName,
				albumName: pollResult.nowPlaying.albumName,
				durationMs: pollResult.nowPlaying.durationMs,
				releaseMbid: pollResult.nowPlaying.releaseMbid,
				visibility
			});
			nowPlayingUpdated = true;
		}

		const now = options?.now ?? new Date();
		const prevWatermarkMs = mirror.watermarkAt?.getTime() ?? 0;
		const nextWatermarkMs =
			pollResult.latestWatermarkMs !== null && pollResult.latestWatermarkMs > prevWatermarkMs
				? pollResult.latestWatermarkMs
				: prevWatermarkMs;
		const nextWatermarkAt = nextWatermarkMs > 0 ? new Date(nextWatermarkMs) : mirror.watermarkAt;

		await db
			.update(mirrors)
			.set({
				watermarkAt: nextWatermarkAt,
				lastSyncAt: now,
				lastError: null
			})
			.where(eq(mirrors.id, mirror.id));

		clearStreamingMirrorBackoff(mirror.id);

		return {
			provider,
			fetched: sortedListens.length,
			imported: batchResult.recorded,
			duplicates: batchResult.duplicates,
			nowPlayingUpdated,
			watermarkAt: nextWatermarkAt ? nextWatermarkAt.toISOString() : null,
			lastSyncAt: now.toISOString()
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : `${provider} sync failed`;
		await db.update(mirrors).set({ lastError: message }).where(eq(mirrors.id, mirror.id));
		recordMirrorFailureBackoff(mirror.id, err, options?.now?.getTime());
		throw err;
	}
}

function resolveStreamingPollConcurrency(requested?: number): number {
	const envRaw = process.env.STREAMING_POLL_CONCURRENCY?.trim();
	const envParsed = envRaw ? Number.parseInt(envRaw, 10) : NaN;
	const candidate =
		typeof requested === 'number' && Number.isFinite(requested)
			? Math.floor(requested)
			: Number.isFinite(envParsed)
				? envParsed
				: DEFAULT_STREAMING_POLL_CONCURRENCY;
	return Math.min(
		MAX_STREAMING_POLL_CONCURRENCY,
		Math.max(MIN_STREAMING_POLL_CONCURRENCY, candidate)
	);
}

export async function runStreamingPollPass(options?: {
	now?: Date;
	concurrency?: number;
}): Promise<StreamingPollPassSummary> {
	const now = options?.now ?? new Date();
	const nowMs = now.getTime();

	const activeMirrors = await db
		.select({
			mirror: mirrors,
			defaultVisibility: localAccounts.defaultVisibility
		})
		.from(mirrors)
		.innerJoin(actors, eq(actors.id, mirrors.actorId))
		.leftJoin(localAccounts, eq(localAccounts.actorId, mirrors.actorId))
		.where(
			and(
				inArray(mirrors.provider, [...STREAMING_PROVIDERS]),
				eq(mirrors.enabled, true),
				eq(mirrors.syncInbound, true),
				isNull(actors.movedToUri)
			)
		);

	const summary: StreamingPollPassSummary = {
		checked: activeMirrors.length,
		synced: 0,
		skippedBackoff: 0,
		errors: 0
	};

	const dueMirrors: Array<{
		mirror: typeof mirrors.$inferSelect;
		provider: StreamingProvider;
		defaultVisibility: string | null;
	}> = [];

	for (const row of activeMirrors) {
		if (!isStreamingProvider(row.mirror.provider)) continue;

		const backoff = mirrorBackoffState.get(row.mirror.id);
		if (backoff && nowMs < backoff.nextAttemptAt) {
			summary.skippedBackoff += 1;
			continue;
		}

		dueMirrors.push({
			mirror: row.mirror,
			provider: row.mirror.provider,
			defaultVisibility: row.defaultVisibility ?? null
		});
	}

	if (dueMirrors.length === 0) {
		return summary;
	}

	const workerCount = Math.min(
		resolveStreamingPollConcurrency(options?.concurrency),
		dueMirrors.length
	);
	let nextIndex = 0;

	const workers = Array.from({ length: workerCount }, async () => {
		while (true) {
			const index = nextIndex;
			if (index >= dueMirrors.length) {
				return;
			}
			nextIndex += 1;
			const item = dueMirrors[index];

			try {
				await syncActorStreamingMirrorInternal(item.mirror.actorId, item.provider, {
					now,
					preloaded: {
						mirror: item.mirror,
						defaultVisibility: item.defaultVisibility
					}
				});
				summary.synced += 1;
			} catch {
				summary.errors += 1;
			}
		}
	});

	await Promise.all(workers);

	return summary;
}

export async function listActorStreamingMirrors(actorId: string): Promise<StreamingMirrorDto[]> {
	const rows = await db
		.select()
		.from(mirrors)
		.where(and(eq(mirrors.actorId, actorId), inArray(mirrors.provider, [...STREAMING_PROVIDERS])));

	return rows.map(serializeStreamingMirror);
}
