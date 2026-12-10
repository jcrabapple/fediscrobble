# Fediverse Client Integration Spec: Post-Time & Live Listening Pills

This specification defines a lightweight, CORS-enabled, zero-fork protocol for Fediverse clients (**Solarium**, **Elk**, **Phanpy**, **Mammut**, **Ice Cubes**, **Ivory**, **Tusky**, **Pachli**, etc.) to display:

1. **Post-Time Listening Pills** — a compact `♫ Artist — Track` pill attached to a Mastodon/GoToSocial post showing what the author was listening to _when they published that post_.
2. **Profile Now Playing Pills** — a live listening indicator on a user's profile header.

All endpoints are unauthenticated, read-only, `Access-Control-Allow-Origin: *` JSON endpoints that strictly exclude `followers`-only plays.

> **Interactive Playground**: Test live lookups, preview light/dark pills, and copy starter snippets at **[fediscrobble.app/developers](https://fediscrobble.app/developers)**.

---

## 1. Graceful Degradation in Non-Supporting Apps

Listening pills are resolved **out-of-band** from standard Mastodon/GoToSocial account profiles — they are **never** appended as text, links, or `#nowplaying` hashtags into `status.content`.

- **Posts in non-supporting apps** render completely unmodified (zero text clutter, zero broken embeds).
- **Profiles in non-supporting apps** simply show the normal clickable link the user added to their profile metadata field (with a green `rel="me"` verification badge because FediScrobble renders `<link rel="me">`) or bio.
- **Intentional music posts stay separate**: when a user _wants_ everyone across all apps to see a track or weekly chart, they use FediScrobble's opt-in **Share Spin** or **3×3 Collage** features.

---

## 2. Zero-Server-Fork Profile Discovery

Clients already receive `account.fields` and `account.note` on every Mastodon/GoToSocial status and profile payload — no extra server endpoints or Mastodon forks are required.

### Supported Profile URLs

Both canonical and short profile URLs are valid on every FediScrobble instance:

- `https://{origin}/users/{handle}`
- `https://{origin}/@{handle}`

### Discovery Order (Safe, Zero Blind Probing)

1. **Profile metadata fields (`account.fields`) — preferred (`source: "field"`)**
   - Extract the anchor `href` (or plain URL) matching `/users/{handle}` or `/@{handle}`.
   - Match when **any** of the following is true:
     - Field label (`field.name`) matches `/\b(fediscrobble|scrobbl\w*|listening|now\s*playing|music)\b/i` (works for **any** custom self-hosted domain, e.g. `music.example.org/@alice`).
     - Hostname matches `/(?:^|\.)fediscrobble\./i`.
     - Hostname is in the client's optional `knownHosts` list.
   - Preserve `verified = Boolean(field.verified_at)` (`rel="me"`). If the user enabled **"Only trust verified profile links"**, ignore fields where `verified_at` is null and skip bio fallback.
2. **Profile bio (`account.note`) fallback (`source: "bio"`, only when `requireVerified` is `false`)**
   - Extract links matching `/users/{handle}` or `/@{handle}` along with the ~60 characters of plain text immediately preceding the link.
   - Match when **either**:
     - Hostname matches `/(?:^|\.)fediscrobble\./i` or `knownHosts`, **OR**
     - The immediately preceding bio text matches `/\b(fediscrobble|scrobbl\w*)\b/i` (e.g. `FediScrobble: https://music.example.org/@alice`).
   - Do **not** match generic words like `"music"` in bios so unrelated links (e.g. `"I love music! Follow https://mastodon.social/@band"`) never false-positive.

### Verifying an Arbitrary Custom Origin

To confirm an arbitrary host speaks FediScrobble (optional, cache for 1 hour):

```http
GET https://{origin}/.well-known/fediscrobble
```

```json
{
	"version": "1.0",
	"software": "fediscrobble",
	"endpoint": "https://fediscrobble.app",
	"listenbrainz_api": "https://fediscrobble.app",
	"audioscrobbler_api": "https://fediscrobble.app/2.0/",
	"stream": "https://fediscrobble.app/api/v1/stream/listens",
	"taste_compare": "https://fediscrobble.app/api/v1/taste/compare?a={handleA}&b={handleB}",
	"actors": {
		"now_playing": "https://fediscrobble.app/api/v1/actors/{handle}/now-playing",
		"at": "https://fediscrobble.app/api/v1/actors/{handle}/at?ts={iso8601}",
		"top": "https://fediscrobble.app/api/v1/actors/{handle}/top",
		"badge": "https://fediscrobble.app/api/v1/actors/{handle}/badge.svg",
		"collage": "https://fediscrobble.app/api/v1/actors/{handle}/collage.png",
		"rotation": "https://fediscrobble.app/users/{username}/rotation"
	}
}
```

---

## 3. CORS Read API Contract (`v1`)

> **Stability promise**: The `v1` JSON keys below (`matched`, `live`, `playing`, `track`, `artist`, `album`, `cover_url`, `listened_at`, `delta_seconds`, `url`, `results`) are backwards-compatible and additive-only.

### Live Profile Now Playing

```http
GET /api/v1/actors/{handle}/now-playing
```

Response (`200 OK`, `Cache-Control: public, max-age=15` when playing; `public, max-age=30` when idle):

```json
{
	"playing": true,
	"actor": {
		"handle": "@jcrabapple@fediscrobble.app",
		"display_name": "Jason",
		"url": "https://fediscrobble.app/users/jcrabapple"
	},
	"track": "a n 0 m a l y",
	"artist": "STARSET",
	"album": "SILOS",
	"cover_url": "https://cdn-images.dzcdn.net/...",
	"started_at": null,
	"expires_at": "2026-12-08T17:20:00.000Z",
	"url": "https://fediscrobble.app/users/jcrabapple"
}
```

### Single Post-Time Lookup

```http
GET /api/v1/actors/{handle}/at?ts=2026-12-08T17:15:00.000Z&window=300
```

- `ts` _(required)_: ISO 8601 timestamp (e.g. Mastodon `status.created_at`) or Unix epoch seconds.
- `window` _(optional)_: Match tolerance in seconds (`60`–`900`, default `300` = ±5 minutes).
- `Cache-Control`: `public, max-age=3600` for historical posts older than `window + 120s`, `public, max-age=30` for recent posts.

Response (`200 OK`):

```json
{
	"matched": true,
	"live": false,
	"ts": "2026-12-08T17:15:00.000Z",
	"window_seconds": 300,
	"actor": {
		"handle": "@jason@fediscrobble.app",
		"display_name": "Jason",
		"url": "https://fediscrobble.app/users/jason"
	},
	"track": "Digital Bath",
	"artist": "Deftones",
	"album": "White Pony",
	"cover_url": "https://coverartarchive.org/...",
	"listened_at": "2026-12-08T17:14:12.000Z",
	"delta_seconds": 48,
	"url": "https://fediscrobble.app/users/jason"
}
```

If no public/unlisted play occurred within `±window`, `matched` is `false` and `track`/`artist` are `null`.

### Batched Timeline Lookup (Recommended)

Resolve up to **50 post timestamps per author in 1 request**:

```http
POST /api/v1/actors/{handle}/at
Content-Type: application/json

{
  "timestamps": [
    "2026-12-08T17:15:00.000Z",
    "2026-12-08T16:40:12.000Z"
  ],
  "window": 300
}
```

_(Comma-separated `GET /api/v1/actors/{handle}/at?ts=t1,t2` is also supported.)_

Response (`200 OK`):

```json
{
	"actor": {
		"handle": "@jason@fediscrobble.app",
		"display_name": "Jason",
		"url": "https://fediscrobble.app/users/jason"
	},
	"window_seconds": 300,
	"results": {
		"2026-12-08T17:15:00.000Z": {
			"matched": true,
			"live": false,
			"ts": "2026-12-08T17:15:00.000Z",
			"track": "Digital Bath",
			"artist": "Deftones",
			"album": "White Pony",
			"cover_url": "https://coverartarchive.org/...",
			"listened_at": "2026-12-08T17:14:12.000Z",
			"delta_seconds": 48
		},
		"2026-12-08T16:40:12.000Z": null
	}
}
```

---

## 4. Recommended User Preferences & Privacy Controls

Because listening pills make direct read requests to each author's linked FediScrobble server (exposing the viewer's IP to that host, similar to remote media or link previews), **every integrating client should expose clear user controls**.

Here is the recommended preference set (implemented as the reference standard in **[Solarium](https://github.com/jcrabapple/solarium)** and exported as `FediScrobbleUserPreferences` in `fediscrobble-pill`):

| Preference Key      | Label                                                      | Recommended Default | Why It Matters                                                                                                                  |
| ------------------- | ---------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`           | **Enable FediScrobble listening pills**                    | App's choice\*      | Master kill switch. When `false`, guarantee **zero** FediScrobble network requests anywhere in the app.                         |
| `showOnPosts`       | **Show listening pills on posts**                          | `true`              | Lets users keep live profile Now Playing while keeping timelines minimal.                                                       |
| `originalPostsOnly` | **Only show on new posts (hide on replies & quote posts)** | `false`             | Keeps busy reply threads and quote chains ultra-clean while still showing pills on top-level original posts.                    |
| `showOnProfiles`    | **Show live "Listening now" on profiles**                  | `true`              | Independent toggle for profile headers.                                                                                         |
| `showArtwork`       | **Show album cover artwork**                               | `true`              | Lets users skip remote album cover image loads (Deezer / Cover Art Archive) and fall back to a local `♫` icon (data-saver/CSP). |
| `followingOnly`     | **Only show for accounts I follow (and myself)**           | `false`             | Prevents random accounts in Local/Federated/Explore timelines from contacting unknown third-party FediScrobble domains.         |
| `requireVerified`   | **Only trust verified profile links (`rel="me"`)**         | `false`             | Ignores bio links and unverified profile fields so spoofed links are never queried.                                             |

_\*Defaulting `enabled` to `true` maximizes discoverability (used by Solarium with a prominent Settings toggle and privacy note); privacy-strict clients may prefer defaulting `enabled` to `false` with an opt-in banner when viewing a profile that links FediScrobble._

### Non-Negotiable Privacy & UX Guardrails

1. **Never query Direct Messages**: Always skip `status.visibility === 'direct'` (built into `shouldShowPostListeningPill()`).
2. **Never send viewer credentials or post text**: Only send the author's handle and post timestamps (`created_at`) to the author's own FediScrobble origin. Never forward Mastodon OAuth tokens or cookies.
3. **Never degrade timeline performance**:
   - Batch timestamps per author (`POST /api/v1/actors/{handle}/at`).
   - Enforce a short network timeout (`2500ms`) and per-origin backoff (`60s`) when a self-hosted server is offline.
   - Cache historical lookups (`> 10m` old) for ≥ 1 hour and live `now-playing` for 30 seconds.
   - Fail silently (`matched: false`, timeout, or network error renders nothing — no broken icons or error banners).
4. **Respect Accessibility & CSP**:
   - Respect `prefers-reduced-motion` / in-app reduced-motion preferences.
   - Validate `cover_url` and `url` protocols (`https:` / `http:` only) before rendering.
   - If your app runs a strict Content Security Policy (`connect-src` / `img-src`), either allow dynamic HTTPS origins when `enabled` is on or proxy requests through your client's backend and respect `showArtwork = false`.

---

## 5. Reference Implementations & Starter Kits

### Web / TypeScript (`packages/fediscrobble-pill`, MIT, 0 dependencies)

Use `packages/fediscrobble-pill/index.ts` (vendor as a single file or install as a workspace package) or load the compiled browser ESM directly from any FediScrobble server (`/sdk/fediscrobble-pill.js`):

```ts
import {
	FediScrobbleClient,
	discoverFediScrobbleProfile,
	shouldShowPostListeningPill,
	DEFAULT_FEDISCROBBLE_PREFERENCES
} from 'fediscrobble-pill';

const fediScrobble = new FediScrobbleClient({
	windowSeconds: 300,
	batchDelayMs: 25,
	timeoutMs: 2500,
	originBackoffMs: 60_000
});

// Inside your StatusCard component:
if (shouldShowPostListeningPill(status, userPrefs)) {
	const profile = discoverFediScrobbleProfile(status.account.fields, {
		note: status.account.note,
		requireVerified: userPrefs.requireVerified
	});
	if (profile) {
		const track = await fediScrobble.getListeningAt(profile, status.created_at);
		// Render compact pill (hide silently when track === null)
	}
}
```

### Drop-in Shadow DOM Web Component

```html
<script type="module">
	import { registerFediScrobblePillElement } from 'https://fediscrobble.app/sdk/fediscrobble-pill.js';
	registerFediScrobblePillElement();
</script>

<!-- Post-time pill -->
<fediscrobble-pill
	origin="https://fediscrobble.app"
	handle="jason"
	ts="2026-12-08T17:15:00Z"
></fediscrobble-pill>

<!-- Live profile pill without remote cover art -->
<fediscrobble-pill
	origin="https://fediscrobble.app"
	handle="jason"
	hide-artwork
></fediscrobble-pill>
```

### Native Mobile Reference Clients (MIT, copy-paste ready)

- **Swift (iOS / macOS — Ice Cubes, Ivory, Mona)**: [`docs/examples/FediScrobbleClient.swift`](examples/FediScrobbleClient.swift)
- **Kotlin (Android — Tusky, Pachli, Moshidon)**: [`docs/examples/FediScrobbleClient.kt`](examples/FediScrobbleClient.kt)
- **React Production Reference (Solarium)**: See `src/components/ListeningPill.tsx` and `src/components/SettingsView.tsx` in [jcrabapple/solarium](https://github.com/jcrabapple/solarium).
