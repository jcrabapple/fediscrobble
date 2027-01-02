/**
 * fediscrobble-pill — Zero-dependency client SDK & <fediscrobble-pill> Web Component
 * for displaying post-time ("Listening to...") and live Now Playing pills in
 * Fediverse clients (Solarium, Elk, Phanpy, Mammut, etc.).
 *
 * MIT License — safe to vendor as a single file or install as a package.
 */

export interface MastodonAccountField {
	name: string;
	value: string;
	verified_at?: string | null;
}

export interface DiscoveredFediScrobbleProfile {
	origin: string;
	handle: string;
	profileUrl: string;
	verified: boolean;
	source: 'field' | 'bio';
}

export interface ListeningTrack {
	matched: boolean;
	live: boolean;
	track: string | null;
	artist: string | null;
	album: string | null;
	cover_url: string | null;
	listened_at: string | null;
	delta_seconds: number | null;
	url: string;
}

export interface DiscoverOptions {
	/** Require Mastodon rel="me" verification (`verified_at` present). Default: false */
	requireVerified?: boolean;
	/** Additional hostnames or origins known to run FediScrobble (matched even without a label hint). */
	knownHosts?: string[];
	/** Optional Mastodon/GoToSocial `account.note` (bio HTML) fallback when no metadata field matches. */
	note?: string | null;
	/** Allow plain http:// and localhost/private-LAN origins (dev/testing only). Default: false */
	allowInsecureHttp?: boolean;
}

export interface FediScrobbleUserPreferences {
	/** Master toggle. When false, zero FediScrobble requests are made. Default: true */
	enabled: boolean;
	/** Show post-time listening pills on timeline/thread statuses. Default: true */
	showOnPosts: boolean;
	/** When true, only show post pills on original top-level posts (hide on replies and quote posts). Default: false */
	originalPostsOnly: boolean;
	/** Show live "Listening now" pill on user profiles. Default: true */
	showOnProfiles: boolean;
	/** Render remote album cover artwork (when false, falls back to a local icon). Default: true */
	showArtwork: boolean;
	/** Only trust Mastodon rel="me" verified metadata fields (ignores bios & unverified fields). Default: false */
	requireVerified: boolean;
	/** Only query FediScrobble servers for the current user and accounts they follow. Default: false */
	followingOnly: boolean;
}

export const DEFAULT_FEDISCROBBLE_PREFERENCES: FediScrobbleUserPreferences = {
	enabled: true,
	showOnPosts: true,
	originalPostsOnly: false,
	showOnProfiles: true,
	showArtwork: true,
	requireVerified: false,
	followingOnly: false
};

export interface StatusEligibilityInput {
	visibility?: string | null;
	in_reply_to_id?: string | null;
	in_reply_to_account_id?: string | null;
	quote?: unknown;
	quote_id?: string | null;
}

export interface ClientOptions {
	fetchImpl?: typeof fetch;
	/** Default match window in seconds (60..900). Default: 300 */
	windowSeconds?: number;
	/** Micro-batching delay in ms to coalesce timeline card lookups. Default: 25 */
	batchDelayMs?: number;
	/** TTL for historical timestamp lookups in ms. Default: 1 hour */
	historicalCacheTtlMs?: number;
	/** TTL for recent/live lookups in ms. Default: 30s */
	liveCacheTtlMs?: number;
	/** Per-request network timeout in ms so offline servers never stall timelines. Default: 2500 */
	timeoutMs?: number;
	/** Backoff window in ms after a network/timeout/5xx failure for an origin. Default: 60s */
	originBackoffMs?: number;
}

const FIELD_LABEL_HINT_RE = /\b(fediscrobble|scrobbl\w*|listening|now\s*playing|music)\b/i;
/**
 * Tighter hint for bio text immediately preceding a link: must end with a FediScrobble/scrobble
 * label within the same clause/line so unrelated mentions never false-positive.
 */
const BIO_LABEL_HINT_RE =
	/(?:^|[\s(>])(?:fediscrobble|scrobbl\w*)(?:\s+(?:at|on|profile))?\s*(?:[:—–\-@]\s*)?$/i;
const BIO_BOUNDARY_SPLIT_RE = /(?:<\/a>|<\/p>|<p\b[^>]*>|<br\s*\/?>|<\/?li\b[^>]*>|\r?\n|[|•·])/i;
const HOST_HINT_RE = /(?:^|\.)fediscrobble\./i;
const HREF_RE = /href=["'](https?:\/\/[^"']+)["']/i;
const ANCHOR_TAG_RE = /<a\b[^>]*\bhref=["'](https?:\/\/[^"']+)["'][^>]*>/gi;
const PLAIN_URL_RE = /(https?:\/\/[^\s<"']+)/gi;
const USER_PATH_RE = /^\/(?:users\/|@)([^/?#]+)\/?$/;
const MAX_CACHE_ENTRIES = 2000;

function ipv4ToUint32(ip: string): number | null {
	const parts = ip.split('.');
	if (parts.length !== 4) return null;
	let out = 0;
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const n = Number(part);
		if (n < 0 || n > 255) return null;
		out = ((out << 8) | n) >>> 0;
	}
	return out;
}

function isPrivateIpv4(num: number): boolean {
	const inCidr = (base: string, bits: number) => {
		const b = ipv4ToUint32(base);
		if (b === null) return false;
		const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
		return (num & mask) >>> 0 === (b & mask) >>> 0;
	};
	return (
		inCidr('0.0.0.0', 8) ||
		inCidr('10.0.0.0', 8) ||
		inCidr('100.64.0.0', 10) ||
		inCidr('127.0.0.0', 8) ||
		inCidr('169.254.0.0', 16) ||
		inCidr('172.16.0.0', 12) ||
		inCidr('192.168.0.0', 16) ||
		inCidr('224.0.0.0', 4) ||
		inCidr('240.0.0.0', 4)
	);
}

function isBlockedOriginHost(rawHostname: string): boolean {
	const h = rawHostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.replace(/\.+$/, '');
	if (!h || h.startsWith('.') || h.includes('..')) return true;
	if (
		h === 'localhost' ||
		h.endsWith('.localhost') ||
		h.endsWith('.local') ||
		h.endsWith('.internal') ||
		h.endsWith('.home.arpa')
	) {
		return true;
	}
	const v4 = ipv4ToUint32(h);
	if (v4 !== null) return isPrivateIpv4(v4);
	if (h.includes(':')) {
		const lower = h.split('%')[0];
		if (lower === '::' || lower === '::1') return true;
		if (lower.startsWith('::ffff:') || lower.startsWith('::')) {
			const tail = lower.slice(lower.lastIndexOf(':') + 1);
			const mappedV4 = ipv4ToUint32(tail);
			if (mappedV4 !== null) return isPrivateIpv4(mappedV4);
			if (lower.startsWith('::ffff:')) return true;
		}
		const firstHex = lower.split(':')[0] || '0';
		const w0 = Number.parseInt(firstHex, 16);
		if (!Number.isFinite(w0)) return true;
		if ((w0 & 0xfe00) === 0xfc00 || (w0 & 0xffc0) === 0xfe80 || (w0 & 0xff00) === 0xff00) {
			return true;
		}
		return false;
	}
	if (!h.includes('.') || /^(?:0x[0-9a-f]+|\d+)$/i.test(h)) return true;
	return false;
}

function isAllowedOriginUrl(parsed: URL, allowInsecureHttp = false): boolean {
	if (parsed.protocol === 'https:') {
		return allowInsecureHttp || !isBlockedOriginHost(parsed.hostname);
	}
	if (allowInsecureHttp && parsed.protocol === 'http:') {
		return true;
	}
	return false;
}

function sanitizeHttpUrl(rawUrl: unknown, fallback: string, allowInsecureHttp = false): string {
	if (typeof rawUrl === 'string' && rawUrl.trim()) {
		try {
			const parsed = new URL(rawUrl.trim());
			if (isAllowedOriginUrl(parsed, allowInsecureHttp)) {
				return parsed.href;
			}
		} catch {
			// Fall through to safe fallback
		}
	}
	return fallback;
}

function normalizeHostEntry(entry: string): string {
	const trimmed = entry.trim().toLowerCase();
	if (!trimmed) return '';
	try {
		if (trimmed.includes('://')) {
			return new URL(trimmed).host.toLowerCase();
		}
		return new URL(`https://${trimmed}`).host.toLowerCase();
	} catch {
		return trimmed.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
	}
}

function extractUrlFromFieldValue(rawValue: string): string | null {
	const hrefMatch = rawValue.match(HREF_RE);
	if (hrefMatch?.[1]) return hrefMatch[1];
	const plainMatch = rawValue.match(/(https?:\/\/[^\s<"']+)/i);
	return plainMatch?.[1] ?? null;
}

function stripTags(html: string): string {
	return html
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

interface BioLinkCandidate {
	url: string;
	precedingText: string;
}

function extractImmediatePrecedingClause(htmlBeforeLink: string): string {
	const segments = htmlBeforeLink.split(BIO_BOUNDARY_SPLIT_RE);
	const tail = segments[segments.length - 1] ?? '';
	return stripTags(tail).slice(-60);
}

function extractBioLinkCandidates(html: string): BioLinkCandidate[] {
	const candidates: BioLinkCandidate[] = [];
	for (const match of html.matchAll(ANCHOR_TAG_RE)) {
		const url = match[1];
		if (!url) continue;
		const idx = match.index ?? 0;
		const precedingRaw = html.slice(Math.max(0, idx - 160), idx);
		candidates.push({ url, precedingText: extractImmediatePrecedingClause(precedingRaw) });
	}
	if (candidates.length === 0) {
		for (const match of html.matchAll(PLAIN_URL_RE)) {
			const url = match[1];
			if (!url) continue;
			const idx = match.index ?? 0;
			const precedingRaw = html.slice(Math.max(0, idx - 160), idx);
			candidates.push({ url, precedingText: extractImmediatePrecedingClause(precedingRaw) });
		}
	}
	return candidates;
}

/**
 * Determine whether a Fediverse status is eligible for a post-time listening pill
 * given the viewer's preferences.
 *
 * Always returns `false` for direct messages (`visibility === 'direct'`) so private
 * conversations never trigger external network requests.
 */
export function shouldShowPostListeningPill(
	status: StatusEligibilityInput,
	prefs: Pick<
		FediScrobbleUserPreferences,
		'enabled' | 'showOnPosts' | 'originalPostsOnly'
	> = DEFAULT_FEDISCROBBLE_PREFERENCES
): boolean {
	if (!prefs.enabled || !prefs.showOnPosts) return false;
	if (status.visibility === 'direct') return false;
	if (prefs.originalPostsOnly) {
		const isReply = Boolean(status.in_reply_to_id || status.in_reply_to_account_id);
		const isQuote = Boolean(status.quote || status.quote_id);
		if (isReply || isQuote) return false;
	}
	return true;
}

/**
 * Inspect Mastodon / GoToSocial `account.fields` (and optional `options.note` bio HTML)
 * to discover a linked FediScrobble profile.
 *
 * Works purely from data clients already fetch — zero extra server endpoints required.
 * Recognizes:
 * - Profile metadata fields labeled with FediScrobble / Scrobble / Listening / Music (any custom domain)
 * - Profile metadata fields or bio links pointing to a `fediscrobble.*` host or `knownHosts`
 * - Bio links on arbitrary custom domains when immediately preceded by a `FediScrobble:` / `Scrobbling:` label
 */
function safeDecodeURIComponent(raw: string): string | null {
	try {
		return decodeURIComponent(raw);
	} catch {
		return null;
	}
}

export function discoverFediScrobbleProfile(
	fields: readonly MastodonAccountField[] | null | undefined,
	options: DiscoverOptions = {}
): DiscoveredFediScrobbleProfile | null {
	const knownHostSet = new Set(
		(options.knownHosts ?? []).map(normalizeHostEntry).filter((h) => h.length > 0)
	);

	const allowInsecureHttp = Boolean(options.allowInsecureHttp);

	if (fields && fields.length > 0) {
		for (const field of fields) {
			const verified = Boolean(field.verified_at);
			if (options.requireVerified && !verified) continue;

			const rawUrl = extractUrlFromFieldValue(field.value || '');
			if (!rawUrl) continue;

			let parsed: URL;
			try {
				parsed = new URL(rawUrl);
			} catch {
				continue;
			}
			if (!isAllowedOriginUrl(parsed, allowInsecureHttp)) continue;

			const pathMatch = parsed.pathname.match(USER_PATH_RE);
			if (!pathMatch?.[1]) continue;

			const hostLower = parsed.host.toLowerCase();
			const matchesHint =
				FIELD_LABEL_HINT_RE.test(field.name || '') ||
				HOST_HINT_RE.test(hostLower) ||
				knownHostSet.has(hostLower);

			if (!matchesHint) continue;

			const handle = safeDecodeURIComponent(pathMatch[1]);
			if (!handle) continue;
			return {
				origin: parsed.origin,
				handle,
				profileUrl: `${parsed.origin}/users/${encodeURIComponent(handle)}`,
				verified,
				source: 'field'
			};
		}
	}

	// Fallback: check account.note (bio HTML) when rel="me" verification isn't required
	if (!options.requireVerified && options.note) {
		for (const candidate of extractBioLinkCandidates(options.note)) {
			let parsed: URL;
			try {
				parsed = new URL(candidate.url);
			} catch {
				continue;
			}
			if (!isAllowedOriginUrl(parsed, allowInsecureHttp)) continue;

			const pathMatch = parsed.pathname.match(USER_PATH_RE);
			if (!pathMatch?.[1]) continue;

			const hostLower = parsed.host.toLowerCase();
			const matchesHost = HOST_HINT_RE.test(hostLower) || knownHostSet.has(hostLower);
			const matchesPrecedingLabel = BIO_LABEL_HINT_RE.test(candidate.precedingText);
			if (!matchesHost && !matchesPrecedingLabel) continue;

			const handle = safeDecodeURIComponent(pathMatch[1]);
			if (!handle) continue;
			return {
				origin: parsed.origin,
				handle,
				profileUrl: `${parsed.origin}/users/${encodeURIComponent(handle)}`,
				verified: false,
				source: 'bio'
			};
		}
	}

	return null;
}

interface CacheEntry<T> {
	value: T;
	expiresAt: number;
}

interface PendingBatchItem {
	ts: string;
	resolve: (val: ListeningTrack | null) => void;
}

/**
 * Caching, auto-batching, resilient client for FediScrobble's CORS read API.
 * Instantiate once per app (e.g., a singleton in Solarium/Elk/Phanpy) so timeline cards
 * automatically coalesce into 1 HTTP request per author.
 */
export class FediScrobbleClient {
	private readonly fetchImpl: typeof fetch;
	private readonly windowSeconds: number;
	private readonly batchDelayMs: number;
	private readonly historicalCacheTtlMs: number;
	private readonly liveCacheTtlMs: number;
	private readonly timeoutMs: number;
	private readonly originBackoffMs: number;

	private readonly atCache = new Map<string, CacheEntry<ListeningTrack | null>>();
	private readonly nowPlayingCache = new Map<string, CacheEntry<ListeningTrack | null>>();
	private readonly wellKnownCache = new Map<string, CacheEntry<boolean>>();
	private readonly originBackoffUntil = new Map<string, number>();
	private readonly pendingBatches = new Map<
		string,
		{
			profile: Pick<DiscoveredFediScrobbleProfile, 'origin' | 'handle'>;
			items: PendingBatchItem[];
			timer: ReturnType<typeof setTimeout>;
		}
	>();

	constructor(options: ClientOptions = {}) {
		this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
		this.windowSeconds = options.windowSeconds ?? 300;
		this.batchDelayMs = options.batchDelayMs ?? 25;
		this.historicalCacheTtlMs = options.historicalCacheTtlMs ?? 60 * 60 * 1000;
		this.liveCacheTtlMs = options.liveCacheTtlMs ?? 30 * 1000;
		this.timeoutMs = options.timeoutMs ?? 2500;
		this.originBackoffMs = options.originBackoffMs ?? 60 * 1000;
	}

	/** Clear all in-memory caches and origin backoffs. */
	clearCache() {
		this.atCache.clear();
		this.nowPlayingCache.clear();
		this.wellKnownCache.clear();
		this.originBackoffUntil.clear();
	}

	private isBackedOff(origin: string): boolean {
		const until = this.originBackoffUntil.get(origin);
		if (!until) return false;
		if (until <= Date.now()) {
			this.originBackoffUntil.delete(origin);
			return false;
		}
		return true;
	}

	private recordOriginFailure(origin: string) {
		if (this.originBackoffMs > 0) {
			if (this.originBackoffUntil.size >= MAX_CACHE_ENTRIES) {
				const oldestKey = this.originBackoffUntil.keys().next().value;
				if (oldestKey !== undefined) this.originBackoffUntil.delete(oldestKey);
			}
			this.originBackoffUntil.set(origin, Date.now() + this.originBackoffMs);
		}
	}

	private setWellKnownCache(origin: string, value: boolean, ttlMs: number) {
		if (this.wellKnownCache.size >= MAX_CACHE_ENTRIES) {
			const oldestKey = this.wellKnownCache.keys().next().value;
			if (oldestKey !== undefined) this.wellKnownCache.delete(oldestKey);
		}
		this.wellKnownCache.set(origin, { value, expiresAt: Date.now() + ttlMs });
	}

	private async fetchWithTimeout(input: string, init?: RequestInit): Promise<Response> {
		if (this.timeoutMs <= 0 || typeof AbortController === 'undefined') {
			return this.fetchImpl(input, init);
		}
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeoutMs);
		try {
			return await this.fetchImpl(input, { ...init, signal: controller.signal });
		} finally {
			clearTimeout(timer);
		}
	}

	/** Verify an arbitrary origin speaks FediScrobble via `/.well-known/fediscrobble`. */
	async isFediScrobbleOrigin(origin: string): Promise<boolean> {
		const normalized = origin.replace(/\/+$/, '');
		const cached = this.wellKnownCache.get(normalized);
		if (cached && cached.expiresAt > Date.now()) {
			return cached.value;
		}
		if (this.isBackedOff(normalized)) return false;

		try {
			const res = await this.fetchWithTimeout(`${normalized}/.well-known/fediscrobble`);
			if (!res.ok) {
				if (res.status >= 500) this.recordOriginFailure(normalized);
				this.setWellKnownCache(normalized, false, 5 * 60_000);
				return false;
			}
			const body = (await res.json()) as { software?: string };
			const ok = body.software === 'fediscrobble';
			this.setWellKnownCache(normalized, ok, ok ? 60 * 60_000 : 5 * 60_000);
			return ok;
		} catch {
			this.recordOriginFailure(normalized);
			return false;
		}
	}

	/** Fetch live Now Playing status for a user profile header. */
	async getNowPlaying(
		profile: Pick<DiscoveredFediScrobbleProfile, 'origin' | 'handle'>
	): Promise<ListeningTrack | null> {
		const origin = profile.origin.replace(/\/+$/, '');
		const key = `${origin}::${profile.handle}`;
		const cached = this.nowPlayingCache.get(key);
		if (cached && cached.expiresAt > Date.now()) {
			return cached.value;
		}
		if (this.isBackedOff(origin)) return null;

		try {
			const url = `${origin}/api/v1/actors/${encodeURIComponent(profile.handle)}/now-playing`;
			const res = await this.fetchWithTimeout(url);
			if (!res.ok) {
				if (res.status >= 500) this.recordOriginFailure(origin);
				return null;
			}
			const data = (await res.json()) as {
				playing?: boolean;
				track?: string | null;
				artist?: string | null;
				album?: string | null;
				cover_url?: string | null;
				url?: string;
			};
			const fallbackProfileUrl = `${origin}/users/${encodeURIComponent(profile.handle)}`;
			const value: ListeningTrack | null =
				data.playing && data.track && data.artist
					? {
							matched: true,
							live: true,
							track: data.track,
							artist: data.artist,
							album: data.album ?? null,
							cover_url: data.cover_url ?? null,
							listened_at: null,
							delta_seconds: 0,
							url: sanitizeHttpUrl(data.url, fallbackProfileUrl)
						}
					: null;

			if (this.nowPlayingCache.size >= MAX_CACHE_ENTRIES) {
				const oldestKey = this.nowPlayingCache.keys().next().value;
				if (oldestKey !== undefined) this.nowPlayingCache.delete(oldestKey);
			}
			this.nowPlayingCache.set(key, { value, expiresAt: Date.now() + this.liveCacheTtlMs });
			return value;
		} catch {
			this.recordOriginFailure(origin);
			return null;
		}
	}

	/**
	 * Fetch what the author was listening to at `timestamp` (e.g., `status.created_at`).
	 * Concurrent calls for the same author are automatically coalesced into a single batch request.
	 */
	getListeningAt(
		profile: Pick<DiscoveredFediScrobbleProfile, 'origin' | 'handle'>,
		timestamp: string | Date
	): Promise<ListeningTrack | null> {
		const origin = profile.origin.replace(/\/+$/, '');
		const ts = timestamp instanceof Date ? timestamp.toISOString() : timestamp.trim();
		const cacheKey = `${origin}::${profile.handle}::${ts}`;
		const cached = this.atCache.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) {
			return Promise.resolve(cached.value);
		}
		if (this.isBackedOff(origin)) {
			return Promise.resolve(null);
		}

		return new Promise((resolve) => {
			const batchKey = `${origin}::${profile.handle}`;
			let batch = this.pendingBatches.get(batchKey);
			if (!batch) {
				const timer = setTimeout(() => {
					void this.flushBatch(batchKey);
				}, this.batchDelayMs);
				batch = { profile: { origin, handle: profile.handle }, items: [], timer };
				this.pendingBatches.set(batchKey, batch);
			}
			batch.items.push({ ts, resolve });
		});
	}

	/** Explicitly batch-fetch multiple post timestamps for a single author in one HTTP request. */
	async getListeningBatch(
		profile: Pick<DiscoveredFediScrobbleProfile, 'origin' | 'handle'>,
		timestamps: readonly (string | Date)[]
	): Promise<Map<string, ListeningTrack | null>> {
		const out = new Map<string, ListeningTrack | null>();
		const origin = profile.origin.replace(/\/+$/, '');
		const normalized = timestamps.map((t) => (t instanceof Date ? t.toISOString() : t.trim()));
		const missing: string[] = [];

		for (const ts of normalized) {
			const cacheKey = `${origin}::${profile.handle}::${ts}`;
			const cached = this.atCache.get(cacheKey);
			if (cached && cached.expiresAt > Date.now()) {
				out.set(ts, cached.value);
			} else if (!missing.includes(ts)) {
				missing.push(ts);
			}
		}

		if (missing.length === 0) return out;
		if (this.isBackedOff(origin)) {
			for (const ts of missing) out.set(ts, null);
			return out;
		}

		const profileUrl = `${origin}/users/${encodeURIComponent(profile.handle)}`;

		for (let i = 0; i < missing.length; i += 50) {
			const chunk = missing.slice(i, i + 50);
			try {
				const endpoint = `${origin}/api/v1/actors/${encodeURIComponent(profile.handle)}/at`;
				let res: Response;
				if (chunk.length === 1) {
					const qs = new URLSearchParams({
						ts: chunk[0],
						window: String(this.windowSeconds)
					});
					res = await this.fetchWithTimeout(`${endpoint}?${qs.toString()}`);
				} else {
					res = await this.fetchWithTimeout(endpoint, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ timestamps: chunk, window: this.windowSeconds })
					});
				}

				if (!res.ok) {
					if (res.status >= 500) this.recordOriginFailure(origin);
					for (const ts of chunk) out.set(ts, null);
					continue;
				}

				if (chunk.length === 1) {
					const single = (await res.json()) as ListeningTrack;
					const val =
						single.matched && single.track && single.artist
							? { ...single, url: sanitizeHttpUrl(single.url, profileUrl) }
							: null;
					this.cacheAt(origin, profile.handle, chunk[0], val);
					out.set(chunk[0], val);
				} else {
					const batchBody = (await res.json()) as {
						actor?: { url?: string };
						results?: Record<string, ListeningTrack | null>;
					};
					const baseUrl = sanitizeHttpUrl(batchBody.actor?.url, profileUrl);
					for (const ts of chunk) {
						const item = batchBody.results?.[ts] ?? null;
						const val =
							item && item.matched && item.track && item.artist
								? { ...item, url: sanitizeHttpUrl(item.url, baseUrl) }
								: null;
						this.cacheAt(origin, profile.handle, ts, val);
						out.set(ts, val);
					}
				}
			} catch {
				this.recordOriginFailure(origin);
				for (const ts of chunk) out.set(ts, null);
			}
		}

		return out;
	}

	private cacheAt(origin: string, handle: string, ts: string, value: ListeningTrack | null) {
		const parsedMs = Date.parse(ts);
		const isHistorical = !Number.isNaN(parsedMs) && Date.now() - parsedMs > 10 * 60 * 1000;
		const ttl = isHistorical ? this.historicalCacheTtlMs : this.liveCacheTtlMs;
		if (this.atCache.size >= MAX_CACHE_ENTRIES) {
			const oldestKey = this.atCache.keys().next().value;
			if (oldestKey !== undefined) this.atCache.delete(oldestKey);
		}
		this.atCache.set(`${origin}::${handle}::${ts}`, {
			value,
			expiresAt: Date.now() + ttl
		});
	}

	private async flushBatch(batchKey: string) {
		const batch = this.pendingBatches.get(batchKey);
		if (!batch) return;
		this.pendingBatches.delete(batchKey);
		clearTimeout(batch.timer);

		const uniqueTs = [...new Set(batch.items.map((item) => item.ts))];
		const results = await this.getListeningBatch(batch.profile, uniqueTs);

		for (const item of batch.items) {
			item.resolve(results.get(item.ts) ?? null);
		}
	}
}

const defaultClient = new FediScrobbleClient();

export function fetchListeningAt(
	profile: Pick<DiscoveredFediScrobbleProfile, 'origin' | 'handle'>,
	timestamp: string | Date
): Promise<ListeningTrack | null> {
	return defaultClient.getListeningAt(profile, timestamp);
}

export function fetchListeningBatch(
	profile: Pick<DiscoveredFediScrobbleProfile, 'origin' | 'handle'>,
	timestamps: readonly (string | Date)[]
): Promise<Map<string, ListeningTrack | null>> {
	return defaultClient.getListeningBatch(profile, timestamps);
}

export function fetchNowPlaying(
	profile: Pick<DiscoveredFediScrobbleProfile, 'origin' | 'handle'>
): Promise<ListeningTrack | null> {
	return defaultClient.getNowPlaying(profile);
}

function escapeHtml(str: string): string {
	return str
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

/**
 * Registers the `<fediscrobble-pill>` Web Component.
 *
 * Attributes:
 * - `origin`: FediScrobble origin (e.g. `https://fediscrobble.app`)
 * - `handle`: listener username or handle (e.g. `jason`)
 * - `ts`: optional ISO 8601 post timestamp (omit to show live Now Playing)
 * - `hide-artwork`: optional boolean attribute to skip remote cover images
 */
export function registerFediScrobblePillElement(
	tagName = 'fediscrobble-pill',
	client: FediScrobbleClient = defaultClient
) {
	if (typeof customElements === 'undefined' || typeof HTMLElement === 'undefined') {
		return;
	}
	if (customElements.get(tagName)) {
		return;
	}

	class FediScrobblePillElement extends HTMLElement {
		static get observedAttributes() {
			return ['origin', 'handle', 'ts', 'hide-artwork'];
		}

		private readonly root: ShadowRoot;
		private renderSeq = 0;

		constructor() {
			super();
			this.root = this.attachShadow({ mode: 'open' });
			this.hidden = true;
		}

		connectedCallback() {
			void this.refresh();
		}

		disconnectedCallback() {
			this.renderSeq++;
		}

		attributeChangedCallback() {
			if (this.isConnected) {
				void this.refresh();
			}
		}

		private async refresh() {
			const seq = ++this.renderSeq;
			const origin = this.getAttribute('origin')?.trim();
			const handle = this.getAttribute('handle')?.trim();
			const ts = this.getAttribute('ts')?.trim();
			const hideArtwork = this.hasAttribute('hide-artwork');

			if (!origin || !handle) {
				this.hidden = true;
				return;
			}

			const track = ts
				? await client.getListeningAt({ origin, handle }, ts)
				: await client.getNowPlaying({ origin, handle });

			if (seq !== this.renderSeq) return;

			if (!track || !track.track || !track.artist) {
				this.hidden = true;
				this.root.innerHTML = '';
				return;
			}

			this.hidden = false;
			const label = `${track.artist} — ${track.track}`;
			const safeOrigin = sanitizeHttpUrl(origin, '');
			const fallbackHref = safeOrigin
				? `${safeOrigin.replace(/\/+$/, '')}/users/${encodeURIComponent(handle)}`
				: '#';
			const safeHref = sanitizeHttpUrl(track.url, fallbackHref);
			const safeCover = track.cover_url ? sanitizeHttpUrl(track.cover_url, '') : '';
			const coverHtml =
				!hideArtwork && safeCover
					? `<img class="cover" src="${escapeHtml(safeCover)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
					: `<span class="note" aria-hidden="true">&#9835;</span>`;

			this.root.innerHTML = `
				<style>
					:host {
						display: inline-block;
						max-width: 100%;
						font-family: system-ui, -apple-system, sans-serif;
						--_fs-accent: var(--fs-pill-accent, #0f766e);
					}
					@media (prefers-color-scheme: dark) {
						:host { --_fs-accent: var(--fs-pill-accent, #2dd4bf); }
					}
					.pill {
						display: inline-flex;
						align-items: center;
						gap: 6px;
						max-width: 100%;
						padding: 3px 10px 3px 5px;
						border-radius: var(--fs-pill-radius, 9999px);
						border: 1px solid var(--fs-pill-border, rgba(45, 212, 191, 0.28));
						background: var(--fs-pill-bg, rgba(20, 184, 166, 0.08));
						color: var(--fs-pill-text, inherit);
						text-decoration: none;
						font-size: 12px;
						line-height: 1.3;
						transition: border-color 120ms ease, background 120ms ease;
					}
					.pill:hover {
						border-color: var(--_fs-accent);
						background: var(--fs-pill-bg-hover, rgba(20, 184, 166, 0.14));
					}
					.pill:focus-visible {
						outline: 2px solid var(--_fs-accent);
						outline-offset: 2px;
					}
					@media (prefers-reduced-motion: reduce) {
						.pill { transition: none; }
					}
					.cover {
						width: 18px;
						height: 18px;
						border-radius: 9999px;
						object-fit: cover;
						flex-shrink: 0;
					}
					.note {
						display: inline-flex;
						align-items: center;
						justify-content: center;
						width: 18px;
						height: 18px;
						border-radius: 9999px;
						background: rgba(45, 212, 191, 0.18);
						color: var(--_fs-accent);
						font-size: 11px;
						flex-shrink: 0;
					}
					.text {
						overflow: hidden;
						text-overflow: ellipsis;
						white-space: nowrap;
					}
					.prefix { opacity: 0.72; font-weight: 500; }
					.live-prefix { color: var(--_fs-accent); font-weight: 600; }
					.artist { font-weight: 600; }
					.sep { opacity: 0.55; }
					.live-dot {
						width: 6px;
						height: 6px;
						border-radius: 9999px;
						background: var(--_fs-accent);
						flex-shrink: 0;
					}
				</style>
				<a
					class="pill"
					href="${escapeHtml(safeHref)}"
					target="_blank"
					rel="noopener noreferrer"
					title="${escapeHtml(track.album ? `${label} (${track.album})` : label)}"
				>
					${coverHtml}
					${!ts && track.live ? '<span class="live-dot" aria-hidden="true"></span>' : ''}
					<span class="text">
						${ts ? '<span class="prefix">Listening to: </span>' : '<span class="live-prefix">Listening now · </span>'}
						<span class="artist">${escapeHtml(track.artist)}</span>
						<span class="sep"> — </span>
						<span class="track">${escapeHtml(track.track)}</span>
					</span>
				</a>
			`;

			const img = this.root.querySelector('img.cover');
			if (img) {
				img.addEventListener(
					'error',
					() => {
						const fallback = document.createElement('span');
						fallback.className = 'note';
						fallback.setAttribute('aria-hidden', 'true');
						fallback.textContent = '\u266b';
						img.replaceWith(fallback);
					},
					{ once: true }
				);
			}
		}
	}

	customElements.define(tagName, FediScrobblePillElement);
}
