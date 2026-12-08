# FediScrobble

**A lightweight, self-hostable ActivityPub music scrobbler and social listening club for the Fediverse.**

Sign in with your existing Mastodon, GoToSocial, Sharkey, or Akkoma handle, scrobble from the music players you already use, share a live **Listening Room** and **Weekly Album Collages** with friends across instances, bridge plays with **ATProto (`fm.teal.feed.play`)**, and let Fediverse clients like **[Solarium](https://github.com/jcrabapple/solarium)** display a subtle _"Listening to..."_ pill on your posts and profile—all backed by a single SQLite database with zero Redis or Postgres required.

> Live flagship instance: **[fediscrobble.app](https://fediscrobble.app)** · Developer Playground: **[fediscrobble.app/developers](https://fediscrobble.app/developers)**

---

## How It Works (Architecture)

Because Mastodon and GoToSocial ignore raw ActivityPub `Listen` activities, FediScrobble uses a **dual-layer federation model** alongside a **CORS-enabled client read API**:

```mermaid
flowchart LR
  Players["Music Players<br/>Pano · Web Scrobbler · Plex<br/>Navidrome · mpdscribble"] -->|ListenBrainz /1/ · Audioscrobbler /2.0/ · Plex| API["FediScrobble<br/>SvelteKit + SQLite WAL"]
  API -->|Layer A: Listen + Audio| AP["ActivityPub Outbox & Music Relays<br/>(Fedify 2.x)"]
  API -->|Layer B: Weekly Collage & Share Spin| Fedi["Mastodon / GoToSocial Followers<br/>(Create Note + Image + Alt Text)"]
  API <-->|fm.teal.feed.play| AT["ATProto / Bluesky / teal.fm PDS"]
  API -->|CORS JSON · SVG · SSE · /at?ts=...| Clients["Fediverse Clients<br/>Solarium · Elk · Phanpy · Ice Cubes · Tusky"]
```

- **Layer A — Structured Scrobble Federation (`Listen` + `Audio`)**: Every scrobble is emitted as an ActivityStreams 2.0 `Listen` wrapping an `Audio` object (aligned with `fm.teal.feed.play` and MusicBrainz IDs), respecting per-user privacy scopes (`Public`, `Unlisted`, or `Followers-only`). Public plays fan out to followers and subscribed **Music Relays** to power the real-time **"Just Played"** ticker and weekly leaderboards without spamming microblog timelines.
- **Layer B — Human-Friendly Fediverse Posts (`Create(Note)` + `Image`)**: Opt-in **Weekly 3×3 / 4×4 / 5×5 Album Collages** (rendered with Satori + Resvg and full generated alt text) and one-click **Share Spin** posts look great in standard Mastodon/GoToSocial feeds.
- **Zero-Fork Client Integration**: Any Fediverse client can read a user's live status or what they were listening to _at the exact timestamp of a Mastodon post_ via CORS-enabled JSON endpoints and our MIT-licensed [`packages/fediscrobble-pill`](packages/fediscrobble-pill) kit—with **zero noise in apps that don't support it**.

---

## For End Users

### 1. Sign in with your Fediverse handle

No new username or password required. Visit your FediScrobble instance, enter your handle (e.g. `@you@mastodon.social`), and authorize via OAuth. FediScrobble creates your companion ActivityPub `Person` actor automatically.

### 2. Connect your music player (zero new apps required)

Click **Generate Scrobble Token** on the home page, then paste it into any supported client:

| Player / Bridge                                                                                                       | Protocol                                                                          | Endpoint                                                                             |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Pano Scrobbler**, **Web Scrobbler**, **Navidrome**, **Jellyfin**, **Feishin**, **Symfonium**, **`multi-scrobbler`** | ListenBrainz v1 (submit, recents, now-playing, following, charts, loves & delete) | `https://your-host` (`Authorization: Token <token>`)                                 |
| **Plex Media Server**                                                                                                 | Plex Webhook                                                                      | `https://your-host/api/webhooks/plex?token=<token>`                                  |
| **`mpdscribble`**, **Audacious**, legacy Last.fm scrobblers                                                           | Audioscrobbler `/2.0/`                                                            | `https://your-host/2.0/` (password = your scrobble token, or pass token as `sk`)     |
| **Last.fm History**                                                                                                   | CSV or Last.fm API                                                                | Profile → **Import & Data Portability** (imports quietly without spamming followers) |
| **Bluesky / teal.fm (`fm.teal.feed.play`)**                                                                           | Two-way ATProto Bridge                                                            | Profile → **ATProto ↔ ActivityPub Bridge**                                           |

All incoming plays pass through **±120-second deduplication** and edition-suffix normalization (so _"Remastered 2011"_ and _"Deluxe Edition"_ don't fragment your charts). Cover art is automatically resolved via MusicBrainz + Cover Art Archive with a Deezer fallback.

### 3. Show listening pills on your Mastodon posts & profile

Add your short FediScrobble profile URL (`https://fediscrobble.app/@yourname` or `/users/yourname`) to either:

- A **profile metadata field** on Mastodon / GoToSocial (e.g. label `FediScrobble` or `Listening` — automatically gets Mastodon's green `rel="me"` verified checkmark), **or**
- Your **profile bio** (e.g. `FediScrobble: https://fediscrobble.app/@yourname`).

Clients that support FediScrobble—starting with **[Solarium](https://github.com/jcrabapple/solarium)**—automatically discover that link and display:

- A subtle **post-time listening pill** (`♫ Artist — Track`) under posts you published while listening to music.
- A live **Listening now** pill on your profile header while you're spinning a track.

In apps that don't support FediScrobble, your posts stay 100% clean (no appended `#nowplaying` boilerplate) and your profile simply shows your normal clickable link.

### 4. Social features, privacy & data ownership

- **Privacy scopes**: Choose **Public** (followers + Music Relay + leaderboards), **Unlisted** (profile + friends only), or **Followers-only** (private listening club—strictly excluded from public APIs, pills, badges, collages, and leaderboards).
- **Live Listening Room (`/friends`)**: See everyone you follow (ActivityPub or pulled Bluesky/teal.fm friends) who is spinning a track right now.
- **Weekly Collages**: Preview/download `3×3`, `4×4`, or `5×5` PNG grids, post on demand, or opt in to automatic Sunday digests with full alt text.
- **Taste Compatibility (`/compare`)**: Compare 30-day or all-time listening overlap with any local or federated listener—complete with shared obsessions and _"You might like from their rotation"_ picks.
- **Milestones, Streaks & Current Rotation Crates**: Track listening streaks, unlock milestone badges, and curate a 10-album shelf federated as an ActivityStreams `OrderedCollection` (`/users/{username}/rotation`).
- **Full Portability**: One-click export in **ListenBrainz JSON** and **ActivityStreams 2.0 JSON-LD**, plus standard ActivityPub `Move` account migration (`alsoKnownAs` / `movedTo`).

---

## For Fediverse Server Admins

FediScrobble is built to run as a **zero-fork sidecar** for a single listener or a whole Mastodon/GoToSocial community:

- **Zero external databases**: Uses a single SQLite file in `WAL` mode (`busy_timeout = 5000`) shared by Drizzle ORM (`better-sqlite3`) and Fedify's `SqliteKvStore` + `SqliteMessageQueue` (`node:sqlite`).
- **No Mastodon/GoToSocial fork required**: Authenticates members via dynamic OAuth (`/api/v1/apps`).

### Option A: Docker Compose (fastest)

```bash
git clone https://github.com/jcrabapple/fediscrobbler.git
cd fediscrobbler
cp .env.example .env
# Edit .env: set PUBLIC_ORIGIN, ORIGIN, ENCRYPTION_KEY, CRON_SECRET
docker compose up -d --build
```

The container automatically runs `drizzle-kit push --force` on boot, persists SQLite under `./data`, runs as a non-root user, and exposes a `HEALTHCHECK` against `/.well-known/fediscrobble`.

### Option B: `systemd` user service + Caddy / Cloudflare Tunnel

```bash
pnpm install --frozen-lockfile
pnpm build
cp .env.example .env   # Configure production URLs and secrets
chmod 600 .env
cp deploy/systemd/fediscrobble.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now fediscrobble.service
```

Proxy `127.0.0.1:3042` over HTTPS using [deploy/Caddyfile.example](deploy/Caddyfile.example) (note `flush_interval -1` for unbuffered SSE streaming) or a Cloudflare Tunnel. An optional systemd timer for weekly digests is included in [deploy/systemd/fediscrobble-digest.timer](deploy/systemd/fediscrobble-digest.timer) (in addition to the built-in in-app scheduler).

### Environment Variables

| Variable            | Required            | Description                                                                                                                   |
| ------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`      | Yes                 | SQLite path (e.g. `./data/fediscrobble.db` or `/app/data/fediscrobble.db`)                                                    |
| `PUBLIC_ORIGIN`     | Yes                 | Canonical public HTTPS origin for ActivityPub actor URIs & OAuth callbacks (e.g. `https://fediscrobble.app`)                  |
| `ORIGIN`            | Yes                 | SvelteKit `@sveltejs/adapter-node` origin (match `PUBLIC_ORIGIN` in production)                                               |
| `ENCRYPTION_KEY`    | Yes (in production) | Random 32-byte hex secret (`openssl rand -hex 32`) used to encrypt stored OAuth & ATProto credentials (`AES-256-GCM`)         |
| `ALLOWED_INSTANCES` | Optional            | Comma-separated allowlist of Fediverse domains allowed to sign in (e.g. `dmv.community,*.example.org`); empty = open to all   |
| `ADMIN_HANDLES`     | Optional            | Comma-separated Fediverse handles allowed to manage Music Relays (e.g. `@you@dmv.community`; defaults to first local account) |
| `CRON_SECRET`       | Optional            | Bearer secret for triggering `POST /api/cron/weekly-digest` externally                                                        |
| `LASTFM_API_KEY`    | Optional            | Server-wide Last.fm API key for user history imports (users can also supply their own)                                        |
| `BODY_SIZE_LIMIT`   | Optional            | Max request body size for Node adapter (defaults to `12M` in Docker/systemd for Last.fm CSV imports)                          |

### Instance Discovery File

FediScrobble serves `GET /.well-known/fediscrobble` with CORS `*`. Instance admins hosting FediScrobble on a sidecar subdomain can optionally mirror that JSON file at `https://yourinstance.social/.well-known/fediscrobble` so clients can also auto-discover the instance's paired scrobble server.

---

## For App & Frontend Developers

Adding live and post-time listening pills to any Fediverse client (**Solarium**, **Elk**, **Phanpy**, **Ice Cubes**, **Ivory**, **Tusky**, **Pachli**, **Moshidon**, or a personal blog) takes ~30 minutes, requires **zero Mastodon server changes**, and works across **any self-hosted FediScrobble domain**.

> Try it live and inspect responses at **[fediscrobble.app/developers](https://fediscrobble.app/developers)**.

### 1. How Zero-Fork Discovery Works

Clients already receive `account.fields` and `account.note` on every Mastodon/GoToSocial status and profile response. Discovery is 100% opt-in and never blindly probes random websites:

1. **Profile metadata fields (`account.fields`)**: Matches `/users/{handle}` or `/@{handle}` on **any domain** when the field label mentions `FediScrobble`, `Scrobble`, `Listening`, `Now Playing`, or `Music` (or when the hostname contains `fediscrobble.`). Preserves Mastodon `rel="me"` verification (`field.verified_at != null`).
2. **Profile bio (`account.note`) fallback** _(skipped if the user enables "Verified links only")_: Matches `/users/{handle}` or `/@{handle}` when either the hostname is `fediscrobble.*` / in `knownHosts`, **or** the link is immediately preceded by a `FediScrobble:` / `Scrobbling:` label (supporting arbitrary self-hosted custom domains like `music.example.org/@alice` without false-positiving on generic music mentions).
3. **Graceful degradation everywhere else**: Because nothing is written into `status.content`, apps without FediScrobble support see completely normal posts and normal profile links.

### 2. Drop-In MIT Client Kits (Web, iOS, Android)

- **TypeScript / Web (`packages/fediscrobble-pill`, MIT, 0 deps)**: Vendor [`packages/fediscrobble-pill/index.ts`](packages/fediscrobble-pill/index.ts) as a single file (as **[Solarium](https://github.com/jcrabapple/solarium)** does), install as a package, or load the compiled browser ESM directly from any FediScrobble server (`/sdk/fediscrobble-pill.js`).
- **Swift (iOS / macOS — Ice Cubes, Ivory, Mona)**: Copy-paste [`docs/examples/FediScrobbleClient.swift`](docs/examples/FediScrobbleClient.swift).
- **Kotlin (Android — Tusky, Pachli, Moshidon)**: Copy-paste [`docs/examples/FediScrobbleClient.kt`](docs/examples/FediScrobbleClient.kt).

#### Headless TypeScript Example (React / Vue / Svelte / Preact)

```ts
import {
	FediScrobbleClient,
	DEFAULT_FEDISCROBBLE_PREFERENCES,
	discoverFediScrobbleProfile,
	shouldShowPostListeningPill
} from './fediscrobble-pill'; // or 'https://fediscrobble.app/sdk/fediscrobble-pill.js'

// Create one app-wide singleton so timeline cards auto-batch into 1 POST per author
const fediScrobble = new FediScrobbleClient({
	windowSeconds: 300, // ±5 minutes around status.created_at
	batchDelayMs: 25, // coalesces concurrent timeline cards automatically
	timeoutMs: 2500, // never stalls timelines if a self-hosted server is slow
	originBackoffMs: 60_000 // backs off unreachable origins for 60s
});

// Inside your StatusCard component:
if (shouldShowPostListeningPill(status, userPrefs)) {
	const profile = discoverFediScrobbleProfile(status.account.fields, {
		note: status.account.note,
		requireVerified: userPrefs.requireVerified
	});

	if (profile) {
		const track = await fediScrobble.getListeningAt(profile, status.created_at);
		// Render a compact pill if track !== null; otherwise render nothing silently
	}
}
```

#### Zero-Build Web Component (`<fediscrobble-pill>`)

```html
<script type="module">
	import { registerFediScrobblePillElement } from 'https://fediscrobble.app/sdk/fediscrobble-pill.js';
	registerFediScrobblePillElement();
</script>

<!-- Post-time listening pill (auto-hides if nothing was playing within ±5m) -->
<fediscrobble-pill
	origin="https://fediscrobble.app"
	handle="jason"
	ts="2026-12-08T17:15:00Z"
></fediscrobble-pill>

<!-- Live profile Now Playing pill (omit ts; add hide-artwork to skip remote images) -->
<fediscrobble-pill origin="https://fediscrobble.app" handle="jason"></fediscrobble-pill>
```

### 3. Recommended User Preferences & Privacy Controls

Because listening pills fetch public JSON from each author's chosen FediScrobble server, **giving users clear controls is essential for Fediverse trust**. Solarium implements this exact preference set (also exported as `FediScrobbleUserPreferences` in `fediscrobble-pill`):

| Setting                                                    | Purpose                                                                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Enable FediScrobble listening pills** _(master toggle)_  | When off, guarantee **zero** FediScrobble network requests anywhere in the app.                                  |
| **Show listening pills on posts**                          | Independent toggle for timeline & thread cards.                                                                  |
| **Only show on new posts (hide on replies & quote posts)** | Keeps dense reply threads and quote chains uncluttered while keeping pills on original top-level posts.          |
| **Show live "Listening now" on profiles**                  | Independent toggle for user profile headers.                                                                     |
| **Show album cover artwork**                               | Lets users skip remote cover images (Deezer / Cover Art Archive) and render a local `♫` icon (data-saver / CSP). |
| **Only show for accounts I follow (and myself)**           | Prevents unknown accounts in Local/Federated/Explore timelines from contacting untrusted third-party servers.    |
| **Only trust verified profile links (`rel="me"`)**         | Restricts discovery strictly to Mastodon-verified metadata fields (`verified_at != null`), ignoring bio links.   |

**Required safety guardrails for every client:**

- **Never query Direct Messages**: Always skip `status.visibility === 'direct'` (`shouldShowPostListeningPill` enforces this automatically).
- **Never forward viewer credentials or post text**: Only send `{ handle, timestamps[] }` to the author's FediScrobble origin.
- **Always batch, timeout, and fail silently**: Use `POST /api/v1/actors/{handle}/at` (up to 50 timestamps/request), enforce a ~2.5s timeout + origin backoff, cache historical lookups for ≥ 1h, and render nothing on `matched: false` or network errors.
- **Respect reduced motion & URL safety**: Disable live-dot animations when reduced motion is preferred, and validate `https:`/`http:` protocols before rendering links or artwork.

### 4. CORS Read API Reference (`v1`)

All read endpoints return `Access-Control-Allow-Origin: *`, strictly exclude `followers`-only plays, and follow an additive-only `v1` backwards-compatibility guarantee:

| Endpoint                                                         | Purpose                                                                                      |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET /.well-known/fediscrobble`                                  | Instance capability & endpoint discovery JSON                                                |
| `GET /api/v1/actors/{handle}/now-playing`                        | Live playing status (`playing`, `track`, `artist`, `album`, `cover_url`, `url`)              |
| `GET /api/v1/actors/{handle}/at?ts={iso}&window=300`             | Track playing at a specific post timestamp (`±60–900s`, cached 1h for historical posts)      |
| `POST /api/v1/actors/{handle}/at`                                | Batched timeline lookup (`{ timestamps: [...], window?: 300 }`, up to 50 timestamps/request) |
| `GET /api/v1/actors/{handle}/top?period=7d\|30d\|all`            | Top artists, albums, and tracks                                                              |
| `GET /api/v1/actors/{handle}/badge.svg`                          | Embeddable live dark-mode SVG pill badge for READMEs/blogs                                   |
| `GET /api/v1/actors/{handle}/collage.png?size=3\|4\|5&period=7d` | PNG album-cover collage with ASCII `X-Alt-Text` header                                       |
| `GET /api/v1/taste/compare?a={h1}&b={h2}&period=30d\|all`        | Taste compatibility score, shared artists/albums, and recommendations                        |
| `GET /api/v1/stream/listens?replay=5`                            | Public Server-Sent Events (SSE) firehose for bots, radios, and visualizations                |
| `GET /users/{username}/rotation`                                 | ActivityStreams 2.0 `OrderedCollection` of the user's Current Rotation crate                 |

Read the complete protocol & privacy specification in **[docs/fediverse-client-integration.md](docs/fediverse-client-integration.md)**.

---

## Tech Stack & Local Development

- **Web & API**: SvelteKit (TypeScript, `@sveltejs/adapter-node`) + Tailwind CSS v4
- **ActivityPub**: Fedify 2.x (`@fedify/fedify`, `@fedify/vocab`, `@fedify/sveltekit`, `@fedify/sqlite`)
- **Database**: SQLite WAL + Drizzle ORM (`better-sqlite3` + `node:sqlite`)
- **Collages**: Satori + `@resvg/resvg-js` + bundled `@fontsource/inter`
- **Testing**: Vitest (12 suites, 50 tests), `svelte-check`, ESLint, Prettier

```bash
cp .env.example .env
pnpm install
pnpm db:push
pnpm dev          # Start local dev server (:5173)
pnpm check        # SvelteKit sync + TypeScript diagnostics
pnpm lint         # Prettier + ESLint
pnpm test         # Run isolated Vitest suite
pnpm build        # Production Node build (build/)
```

## License

MIT — see [LICENSE](LICENSE).
