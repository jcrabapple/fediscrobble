# Fediverse Client Integration Spec: Post-Time & Live Listening Pills

This specification defines a lightweight, CORS-enabled, zero-fork protocol for Fediverse clients (**Solarium**, **Elk**, **Phanpy**, **Mammut**, **Ice Cubes**, **Tusky**, etc.) to display:

1. **Post-Time Listening Pills** — a compact `♫ Artist — Track` pill attached to a Mastodon/GoToSocial post showing what the author was listening to _when they published that post_.
2. **Profile Now Playing Pills** — a live listening indicator on a user's profile header.

All endpoints are unauthenticated read-only `Access-Control-Allow-Origin: *` JSON endpoints that strictly exclude `followers`-only plays.

---

## 1. Zero-Server-Fork Discovery

Users link their FediScrobble profile in a standard Mastodon/GoToSocial profile metadata field (`account.fields`), e.g.:

- **Label**: `FediScrobble` (or `Listening` / `Music` / `Scrobbles`)
- **Value**: `https://fediscrobble.snakepit.us/users/jason`

Clients already receive `account.fields` on every status and profile response. Extract the anchor URL matching `https://{origin}/users/{handle}` and optionally verify `field.verified_at != null` (`rel="me"`).

To verify an arbitrary custom domain runs FediScrobble, fetch:

```http
GET https://{origin}/.well-known/fediscrobble
```

```json
{
	"version": "1.0",
	"software": "fediscrobble",
	"endpoint": "https://fediscrobble.snakepit.us",
	"actors": {
		"now_playing": "https://fediscrobble.snakepit.us/api/v1/actors/{handle}/now-playing",
		"at": "https://fediscrobble.snakepit.us/api/v1/actors/{handle}/at?ts={iso8601}",
		"top": "https://fediscrobble.snakepit.us/api/v1/actors/{handle}/top",
		"badge": "https://fediscrobble.snakepit.us/api/v1/actors/{handle}/badge.svg",
		"collage": "https://fediscrobble.snakepit.us/api/v1/actors/{handle}/collage.png"
	}
}
```

---

## 2. Post-Time Lookup API (`/api/v1/actors/{handle}/at`)

### Single Post Lookup

```http
GET /api/v1/actors/{handle}/at?ts=2026-12-08T17:15:00.000Z&window=300
```

- `ts` _(required)_: ISO 8601 timestamp (e.g. Mastodon `status.created_at`) or Unix epoch seconds.
- `window` _(optional)_: Match tolerance in seconds (`60`–`900`, default `300` = ±5 minutes).
- `Cache-Control`: `public, max-age=3600` for historical posts (`> 10m` old), `public, max-age=30` for recent posts.

Response (`200 OK`):

```json
{
	"matched": true,
	"live": false,
	"ts": "2026-12-08T17:15:00.000Z",
	"window_seconds": 300,
	"actor": {
		"handle": "@jason@fediscrobble.snakepit.us",
		"display_name": "Jason",
		"url": "https://fediscrobble.snakepit.us/users/jason"
	},
	"track": "Digital Bath",
	"artist": "Deftones",
	"album": "White Pony",
	"cover_url": "https://coverartarchive.org/...",
	"listened_at": "2026-12-08T17:14:12.000Z",
	"delta_seconds": 48,
	"url": "https://fediscrobble.snakepit.us/users/jason"
}
```

If no public/unlisted play occurred within `±window`, `matched` is `false` and `track`/`artist` are `null`.

### Batched Timeline Lookup (Recommended for Clients)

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
		"handle": "@jason@fediscrobble.snakepit.us",
		"display_name": "Jason",
		"url": "https://fediscrobble.snakepit.us/users/jason"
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

## 3. Drop-In Starter Snippets

### TypeScript / Web (using MIT-licensed `packages/fediscrobble-pill`)

The zero-dependency package in `packages/fediscrobble-pill` (also served standalone at `/sdk/fediscrobble-pill.js`) handles field discovery, in-memory TTL caching, 25ms timeline micro-batching, and a Shadow DOM `<fediscrobble-pill>` Web Component.

```ts
import {
	FediScrobbleClient,
	discoverFediScrobbleProfile,
	registerFediScrobblePillElement
} from 'fediscrobble-pill';

registerFediScrobblePillElement();

const client = new FediScrobbleClient();
const profile = discoverFediScrobbleProfile(status.account.fields);
if (profile) {
	const track = await client.getListeningAt(profile, status.created_at);
}
```

### Kotlin (Android — Mammut / Tusky / Pachli)

```kotlin
val url = "$origin/api/v1/actors/$handle/at?ts=${URLEncoder.encode(status.createdAt, "UTF-8")}"
val res = httpClient.newCall(Request.Builder().url(url).build()).execute()
// Parse { matched, track, artist, album, cover_url, url }
```

### Swift (iOS / macOS — Ice Cubes / Ivory)

```swift
var comps = URLComponents(string: "\(origin)/api/v1/actors/\(handle)/at")!
comps.queryItems = [URLQueryItem(name: "ts", value: status.createdAt)]
let (data, _) = try await URLSession.shared.data(from: comps.url!)
// Decode ListeningAtResponse { matched, track, artist, album, coverUrl, url }
```

---

## 4. Privacy & Caching Guidelines for Clients

- Only query authors who explicitly linked a FediScrobble profile in `account.fields` (opt-in by design).
- Always batch timestamps per author when rendering a timeline (use `FediScrobbleClient`, which batches automatically).
- Cache historical `ts` lookups (`> 10m` old) for at least 1 hour; cache live `now-playing` lookups for 30 seconds.
- Hide the pill silently on `matched: false` or network errors so timelines never show broken UI.
