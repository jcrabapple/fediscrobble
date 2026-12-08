/**
 * fediscrobble-pill v0.1.0 — Standalone Browser ESM SDK & <fediscrobble-pill> Web Component
 * MIT License — https://fediscrobble.snakepit.us
 */

const LABEL_HINT_RE = /\b(fediscrobble|scrobbl\w*|listening|now\s*playing|music)\b/i;
const HOST_HINT_RE = /(?:^|\.)fediscrobble\./i;
const HREF_RE = /href=["'](https?:\/\/[^"']+)["']/i;
const HREF_ALL_RE = /href=["'](https?:\/\/[^"']+)["']/gi;
const PLAIN_URL_RE = /(https?:\/\/[^\s<"']+)/i;
const USER_PATH_RE = /^\/(?:users\/|@)([^/?#]+)\/?$/;

function extractUrlFromFieldValue(rawValue) {
	const hrefMatch = String(rawValue || '').match(HREF_RE);
	if (hrefMatch && hrefMatch[1]) return hrefMatch[1];
	const plainMatch = String(rawValue || '').match(PLAIN_URL_RE);
	return plainMatch && plainMatch[1] ? plainMatch[1] : null;
}

function extractAllUrls(html) {
	const urls = [];
	for (const match of String(html || '').matchAll(HREF_ALL_RE)) {
		if (match[1]) urls.push(match[1]);
	}
	if (urls.length === 0) {
		const plain = String(html || '').match(PLAIN_URL_RE);
		if (plain && plain[1]) urls.push(plain[1]);
	}
	return urls;
}

export function discoverFediScrobbleProfile(fields, options = {}) {
	const knownHostSet = new Set((options.knownHosts || []).map((h) => String(h).toLowerCase()));

	if (Array.isArray(fields) && fields.length > 0) {
		for (const field of fields) {
			const verified = Boolean(field && field.verified_at);
			if (options.requireVerified && !verified) continue;

			const rawUrl = extractUrlFromFieldValue(field && field.value);
			if (!rawUrl) continue;

			let parsed;
			try {
				parsed = new URL(rawUrl);
			} catch {
				continue;
			}
			if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;

			const pathMatch = parsed.pathname.match(USER_PATH_RE);
			if (!pathMatch || !pathMatch[1]) continue;

			const hostLower = parsed.host.toLowerCase();
			const matchesHint =
				LABEL_HINT_RE.test((field && field.name) || '') ||
				HOST_HINT_RE.test(hostLower) ||
				knownHostSet.has(hostLower);

			if (!matchesHint) continue;

			const handle = decodeURIComponent(pathMatch[1]);
			return {
				origin: parsed.origin,
				handle,
				profileUrl: `${parsed.origin}/users/${encodeURIComponent(handle)}`,
				verified
			};
		}
	}

	if (!options.requireVerified && options.note) {
		for (const rawUrl of extractAllUrls(options.note)) {
			let parsed;
			try {
				parsed = new URL(rawUrl);
			} catch {
				continue;
			}
			if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;

			const pathMatch = parsed.pathname.match(USER_PATH_RE);
			if (!pathMatch || !pathMatch[1]) continue;

			const hostLower = parsed.host.toLowerCase();
			if (!HOST_HINT_RE.test(hostLower) && !knownHostSet.has(hostLower)) continue;

			const handle = decodeURIComponent(pathMatch[1]);
			return {
				origin: parsed.origin,
				handle,
				profileUrl: `${parsed.origin}/users/${encodeURIComponent(handle)}`,
				verified: false
			};
		}
	}

	return null;
}

export class FediScrobbleClient {
	constructor(options = {}) {
		this.fetchImpl = options.fetchImpl || ((...args) => globalThis.fetch(...args));
		this.windowSeconds = options.windowSeconds ?? 300;
		this.batchDelayMs = options.batchDelayMs ?? 25;
		this.historicalCacheTtlMs = options.historicalCacheTtlMs ?? 60 * 60 * 1000;
		this.liveCacheTtlMs = options.liveCacheTtlMs ?? 30 * 1000;
		this.atCache = new Map();
		this.nowPlayingCache = new Map();
		this.wellKnownCache = new Map();
		this.pendingBatches = new Map();
	}

	async isFediScrobbleOrigin(origin) {
		const normalized = String(origin).replace(/\/+$/, '');
		const cached = this.wellKnownCache.get(normalized);
		if (cached && cached.expiresAt > Date.now()) return cached.value;
		try {
			const res = await this.fetchImpl(`${normalized}/.well-known/fediscrobble`);
			if (!res.ok) {
				this.wellKnownCache.set(normalized, { value: false, expiresAt: Date.now() + 5 * 60_000 });
				return false;
			}
			const body = await res.json();
			const ok = body && body.software === 'fediscrobble';
			this.wellKnownCache.set(normalized, {
				value: ok,
				expiresAt: Date.now() + (ok ? 60 * 60_000 : 5 * 60_000)
			});
			return ok;
		} catch {
			return false;
		}
	}

	async getNowPlaying(profile) {
		const key = `${profile.origin}::${profile.handle}`;
		const cached = this.nowPlayingCache.get(key);
		if (cached && cached.expiresAt > Date.now()) return cached.value;

		try {
			const origin = profile.origin.replace(/\/+$/, '');
			const url = `${origin}/api/v1/actors/${encodeURIComponent(profile.handle)}/now-playing`;
			const res = await this.fetchImpl(url);
			if (!res.ok) return null;
			const data = await res.json();
			const value =
				data && data.playing && data.track && data.artist
					? {
							matched: true,
							live: true,
							track: data.track,
							artist: data.artist,
							album: data.album ?? null,
							cover_url: data.cover_url ?? null,
							listened_at: null,
							delta_seconds: 0,
							url: data.url || `${origin}/users/${encodeURIComponent(profile.handle)}`
						}
					: null;
			this.nowPlayingCache.set(key, { value, expiresAt: Date.now() + this.liveCacheTtlMs });
			return value;
		} catch {
			return null;
		}
	}

	getListeningAt(profile, timestamp) {
		const ts = timestamp instanceof Date ? timestamp.toISOString() : String(timestamp).trim();
		const cacheKey = `${profile.origin}::${profile.handle}::${ts}`;
		const cached = this.atCache.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);

		return new Promise((resolve) => {
			const batchKey = `${profile.origin}::${profile.handle}`;
			let batch = this.pendingBatches.get(batchKey);
			if (!batch) {
				const timer = setTimeout(() => {
					void this.flushBatch(batchKey);
				}, this.batchDelayMs);
				batch = { profile, items: [], timer };
				this.pendingBatches.set(batchKey, batch);
			}
			batch.items.push({ ts, resolve });
		});
	}

	async getListeningBatch(profile, timestamps) {
		const out = new Map();
		const normalized = timestamps.map((t) => (t instanceof Date ? t.toISOString() : String(t).trim()));
		const missing = [];

		for (const ts of normalized) {
			const cacheKey = `${profile.origin}::${profile.handle}::${ts}`;
			const cached = this.atCache.get(cacheKey);
			if (cached && cached.expiresAt > Date.now()) {
				out.set(ts, cached.value);
			} else if (!missing.includes(ts)) {
				missing.push(ts);
			}
		}

		if (missing.length === 0) return out;

		const origin = profile.origin.replace(/\/+$/, '');
		const profileUrl = `${origin}/users/${encodeURIComponent(profile.handle)}`;

		for (let i = 0; i < missing.length; i += 50) {
			const chunk = missing.slice(i, i + 50);
			try {
				const endpoint = `${origin}/api/v1/actors/${encodeURIComponent(profile.handle)}/at`;
				let res;
				if (chunk.length === 1) {
					const qs = new URLSearchParams({ ts: chunk[0], window: String(this.windowSeconds) });
					res = await this.fetchImpl(`${endpoint}?${qs.toString()}`);
				} else {
					res = await this.fetchImpl(endpoint, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ timestamps: chunk, window: this.windowSeconds })
					});
				}
				if (!res.ok) {
					for (const ts of chunk) out.set(ts, null);
					continue;
				}
				if (chunk.length === 1) {
					const single = await res.json();
					const val =
						single && single.matched && single.track && single.artist
							? { ...single, url: single.url || profileUrl }
							: null;
					this.cacheAt(profile, chunk[0], val);
					out.set(chunk[0], val);
				} else {
					const batchBody = await res.json();
					const baseUrl = (batchBody && batchBody.actor && batchBody.actor.url) || profileUrl;
					for (const ts of chunk) {
						const item = (batchBody && batchBody.results && batchBody.results[ts]) || null;
						const val =
							item && item.matched && item.track && item.artist
								? { ...item, url: item.url || baseUrl }
								: null;
						this.cacheAt(profile, ts, val);
						out.set(ts, val);
					}
				}
			} catch {
				for (const ts of chunk) out.set(ts, null);
			}
		}

		return out;
	}

	cacheAt(profile, ts, value) {
		const parsedMs = Date.parse(ts);
		const isHistorical = !Number.isNaN(parsedMs) && Date.now() - parsedMs > 10 * 60 * 1000;
		const ttl = isHistorical ? this.historicalCacheTtlMs : this.liveCacheTtlMs;
		this.atCache.set(`${profile.origin}::${profile.handle}::${ts}`, {
			value,
			expiresAt: Date.now() + ttl
		});
	}

	async flushBatch(batchKey) {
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

export const fetchListeningAt = (profile, ts) => defaultClient.getListeningAt(profile, ts);
export const fetchListeningBatch = (profile, list) => defaultClient.getListeningBatch(profile, list);
export const fetchNowPlaying = (profile) => defaultClient.getNowPlaying(profile);

function escapeHtml(str) {
	return String(str)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

export function registerFediScrobblePillElement(
	tagName = 'fediscrobble-pill',
	client = defaultClient
) {
	if (typeof customElements === 'undefined' || typeof HTMLElement === 'undefined') return;
	if (customElements.get(tagName)) return;

	class FediScrobblePillElement extends HTMLElement {
		static get observedAttributes() {
			return ['origin', 'handle', 'ts'];
		}

		constructor() {
			super();
			this.root = this.attachShadow({ mode: 'open' });
			this.renderSeq = 0;
			this.hidden = true;
		}

		connectedCallback() {
			void this.refresh();
		}

		attributeChangedCallback() {
			if (this.isConnected) void this.refresh();
		}

		async refresh() {
			const seq = ++this.renderSeq;
			const origin = (this.getAttribute('origin') || '').trim();
			const handle = (this.getAttribute('handle') || '').trim();
			const ts = (this.getAttribute('ts') || '').trim();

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
			const coverHtml =
				track.cover_url && /^https?:\/\//i.test(track.cover_url)
					? `<img class="cover" src="${escapeHtml(track.cover_url)}" alt="" loading="lazy" />`
					: `<span class="note" aria-hidden="true">&#9835;</span>`;

			this.root.innerHTML = `
				<style>
					:host { display: inline-block; max-width: 100%; font-family: system-ui, -apple-system, sans-serif; }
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
						border-color: var(--fs-pill-accent, #2dd4bf);
						background: var(--fs-pill-bg-hover, rgba(20, 184, 166, 0.14));
					}
					.cover { width: 18px; height: 18px; border-radius: 9999px; object-fit: cover; flex-shrink: 0; }
					.note {
						display: inline-flex; align-items: center; justify-content: center;
						width: 18px; height: 18px; border-radius: 9999px;
						background: rgba(45, 212, 191, 0.18); color: var(--fs-pill-accent, #2dd4bf);
						font-size: 11px; flex-shrink: 0;
					}
					.text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
					.artist { font-weight: 600; }
					.sep { opacity: 0.55; }
					.live-dot { width: 6px; height: 6px; border-radius: 9999px; background: var(--fs-pill-accent, #2dd4bf); flex-shrink: 0; }
				</style>
				<a
					class="pill"
					href="${escapeHtml(track.url)}"
					target="_blank"
					rel="noopener noreferrer"
					aria-label="Listening to ${escapeHtml(label)}"
					title="${escapeHtml(track.album ? `${label} (${track.album})` : label)}"
				>
					${coverHtml}
					${track.live ? '<span class="live-dot" aria-hidden="true"></span>' : ''}
					<span class="text">
						<span class="artist">${escapeHtml(track.artist)}</span>
						<span class="sep"> — </span>
						<span class="track">${escapeHtml(track.track)}</span>
					</span>
				</a>
			`;
		}
	}

	customElements.define(tagName, FediScrobblePillElement);
}
