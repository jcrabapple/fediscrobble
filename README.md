# FediScrobble

**Track the music you listen to, share a live listening club with friends, and display subtle "Listening to" pills on your Fediverse posts — without spamming anyone's timeline.**

FediScrobble is a lightweight, open-source, self-hostable music scrobbler built for the Fediverse (Mastodon, GoToSocial, Sharkey, Akkoma, Pleroma) and compatible with **ListenBrainz**, **Last.fm (Audioscrobbler 2.0)**, **Plex**, and **ATProto / teal.fm (`fm.teal.feed.play`)**. It runs as a single Node.js service backed by a single SQLite database — no Postgres, Redis, or Mastodon server modifications required.

- **Live instance**: **[fediscrobble.app](https://fediscrobble.app)**
- **Apps & extensions**: **[fediscrobble.app/apps](https://fediscrobble.app/apps)**
- **Interactive developer playground**: **[fediscrobble.app/developers](https://fediscrobble.app/developers)**

---

## Table of Contents

1. [What FediScrobble Does & How Every Part Works](#1-what-fediscrobble-does--how-every-part-works)
2. [End-User Setup Guide (Plain-Language Walkthrough)](#2-end-user-setup-guide-plain-language-walkthrough)
3. [Guide for Fediverse App & Website Developers](#3-guide-for-fediverse-app--website-developers)
4. [Self-Hosting & Server Admin Guide](#4-self-hosting--server-admin-guide)
5. [Complete API & Protocol Reference](#5-complete-api--protocol-reference)
6. [Tech Stack & Local Development](#6-tech-stack--local-development)

---

## 1. What FediScrobble Does & How Every Part Works

If you have ever used Last.fm or ListenBrainz, "scrobbling" simply means keeping an automatic log of the songs you play across your phone, computer, or home media server so you can see your listening habits, discover new albums, and compare music taste with friends.

Bringing music tracking to the Fediverse normally runs into a big problem: **if a bot posted every song you played to Mastodon, you would flood timelines with dozens of posts a day**, and standard microblog servers ignore raw machine-readable music activities.

FediScrobble solves this by separating **silent background music tracking**, **opt-in visual posts**, and **client-side listening pills**:

```mermaid
flowchart LR
  Players["Your Music Apps<br/>Pano Scrobbler · Web Scrobbler<br/>Navidrome · Jellyfin · Plex · MPD"] -->|ListenBrainz /1/<br/>Audioscrobbler /2.0/<br/>Plex Webhook| FS["FediScrobble<br/>SvelteKit + SQLite WAL"]
  FS -->|1. Silent structured plays<br/>ActivityPub Listen + Audio| AP["Other FediScrobble Nodes<br/>& Music Relays"]
  FS -->|2. Opt-in visual posts<br/>Weekly Collages & Share Spin| Fedi["Mastodon / GoToSocial<br/>Followers"]
  FS <-->|Two-way sync<br/>fm.teal.feed.play| AT["Bluesky / teal.fm<br/>ATProto PDS"]
  FS -->|3. Public CORS JSON & SVG<br/>Live & post-time lookups| Clients["Fediverse Clients<br/>Solarium · Web · iOS · Android"]
```

### Every component of the service explained

#### A. Passwordless Sign-In with Your Fediverse Handle

- **What it does**: You sign in with the Mastodon, GoToSocial, Sharkey, or Akkoma account you already have (for example, `@you@mastodon.social`). There is no new password to create or remember.
- **How it works**: FediScrobble dynamically registers an OAuth client with your home server (`/api/v1/apps`), verifies your account URL on that server, encrypts OAuth tokens at rest using `AES-256-GCM`, and creates your companion ActivityPub music actor (`@yourname@fediscrobble.app`).

#### B. Universal Scrobble Ingestion, Deduplication & Artwork Lookup

- **What it does**: Accepts "Now Playing" updates and finished track plays from virtually any music player on Android, iOS, desktop, web browsers, or self-hosted media servers — and lets full-featured apps like **Pano Scrobbler** browse your recent scrobbles, charts, friends, and loved tracks natively inside the app.
- **How it works**:
  - **Three ingestion protocols**: Full **ListenBrainz v1** (`/1/submit-listens`, `/1/validate-token`, plus read/charts/following/feedback/delete endpoints), legacy **Last.fm Audioscrobbler 2.0** (`/2.0/`), and **Plex Webhooks** (`/api/webhooks/plex`).
  - **Smart deduplication (`±120 seconds`)**: If two devices report the same song within two minutes, FediScrobble merges them automatically so plays are never double-counted.
  - **Edition cleanup**: Strips noisy suffixes like _"(Remastered 2011)"_ or _"(Deluxe Edition)"_ when grouping tracks and albums so your charts stay clean across Unicode scripts.
  - **Automatic cover art**: Resolves album covers in the background via **MusicBrainz + Cover Art Archive** (respecting MusicBrainz's 1 req/s rate limit) with an automatic **Deezer** fallback.

#### C. Dual-Layer ActivityPub Federation (Zero Timeline Spam)

- **Layer 1 — Structured music federation (`Listen` + `Audio`)**: Every play is recorded as an ActivityStreams 2.0 `Listen` activity wrapping an `Audio` object (with artist, album, duration, and MusicBrainz IDs aligned with `fm.teal.feed.play`). Public plays federate to other FediScrobble instances and subscribed **ActivityPub Music Relays** to power real-time feeds and weekly charts without creating microblog posts.
- **Layer 2 — Human-friendly Mastodon posts (`Create(Note)` + `Image`)**: Normal Mastodon posts are **only** sent when you explicitly ask for them:
  - **Share spin**: A one-click button next to your currently playing track or any recent spin on your profile to post that song (with cover art) to your followers.
  - **Album collages & Sunday weekly digest**: Generate a `3×3`, `4×4`, or `5×5` PNG grid of your top album covers (rendered server-side with Satori + Resvg and complete screen-reader alt text) on demand, or opt into an automatic Sunday `18:00 UTC` weekly digest.

#### D. Zero-Fork "Listening Pills" in Fediverse Apps

- **What it does**: When you link your FediScrobble profile on your Mastodon profile, supporting Fediverse clients (like **[Solarium](https://github.com/jcrabapple/solarium)**) display a live **"Listening now"** badge on your profile header and a subtle **"Listening to: Artist — Track"** pill underneath posts you wrote while music was playing.
- **How it works**: Nothing is injected into your post text (`status.content`). Supporting apps read your profile link, batch-query FediScrobble's public CORS API for the post's timestamp (`±5 minutes`), and render a native UI pill. In apps without FediScrobble support, your posts look 100% normal with zero `#nowplaying` clutter.

#### E. The Social Listening Club (Web Interface)

- **Club (`/`)**: Live real-time **Just played** stream (powered by Server-Sent Events so new spins appear live without refreshing), weekly top album sleeves, tabbed weekly rankings (**Top artists**, **Top tracks**, **Active listeners**), and your personal player setup console.
- **Your Profile (`/users/{username}` and `/@{username}`)**: Shows what you are spinning right now, your total spins, listening streaks and milestones, `7 days` / `30 days` / `All time` top albums and artists, **Current rotation** (a curated 10-album record shelf federated as an ActivityStreams `OrderedCollection`), liked tracks (`/@{username}/likes`), and recent spins.
- **Settings (`/settings`)**: Dedicated owner workspace for privacy & follow-approval controls, scrobble tokens, Mastodon `rel="me"` pills & embed snippets, album collages & Sunday weekly digests, Last.fm import/export, ATProto (`teal.fm`) mirroring, and ActivityPub `Move` migration.
- **Listening room (`/friends`)**: A live turntable view showing everyone you follow (local users, remote ActivityPub music actors, or pulled Bluesky/`teal.fm` friends) who is playing a song right now, their recent spins, and your **Followers & requests** approval queue.
- **Taste match (`/compare`)**: Compares your 30-day or all-time listening history with any local or federated listener, calculating a `0–100%` compatibility score, shared favorite artists and albums, and _"Fresh picks"_ from their crate that you haven't played yet.

#### F. Privacy Scopes, ATProto Bridge & Data Ownership

- **Three visibility scopes** (set your default on the home page or in **Settings**):

  | Scope              | Shows on your profile & to friends? | Shows in global Club feed, charts & relays? | Shows in direct CORS API/pills? | Included in public collage/digest posts? |
  | :----------------- | :---------------------------------- | :------------------------------------------ | :------------------------------ | :--------------------------------------- |
  | **Public**         | Yes                                 | Yes                                         | Yes                             | Yes                                      |
  | **Unlisted**       | Yes                                 | No                                          | Yes (direct lookup only)        | No (public plays only)                   |
  | **Followers only** | Accepted followers & yourself only  | **Never**                                   | **Never** (strictly excluded)   | **Never**                                |

  Switching to **Followers only** automatically enables **Require follow approval** (`manuallyApprovesFollowers`), so new followers wait in your **Listening room** approval queue before they can see private plays or likes.

- **Two-way Bluesky / `teal.fm` bridge**: Optionally sync `fm.teal.feed.play` records inbound from — and/or outbound to — your ATProto Personal Data Server (PDS), with built-in echo-loop prevention.
- **Full data portability & migration**: Quietly import historical plays from a **Last.fm CSV** or the **Last.fm API** (without flooding followers), export your complete archive anytime as **ListenBrainz JSON** or **ActivityStreams 2.0 JSON-LD**, or migrate followers between instances using standard ActivityPub `Move` (`alsoKnownAs` / `movedTo`).

---

## 2. End-User Setup Guide (Plain-Language Walkthrough)

You do not need to install any new server software to use FediScrobble — you can start right away on **[fediscrobble.app](https://fediscrobble.app)** (or any community-hosted instance).

### Step 1: Sign in with your Fediverse handle

1. Open **[fediscrobble.app](https://fediscrobble.app)**.
2. Type your full Fediverse handle into the sign-in box (for example, `@alex@mastodon.social`) and click **Sign in with Fediverse**.
3. Click **Authorize** on your home server when prompted (requests `read:accounts read:search write:statuses write:media` upfront so opt-in spin shares, album collages, and Boost-or-Native Mastodon cross-posting work without a second OAuth prompt). You will land back on FediScrobble signed in.
4. _(Optional)_ Choose your **Default play scope** (`Public`, `Unlisted`, or `Followers only`) in the top card or under **Settings**.

### Step 2: Generate your personal Scrobble Token

1. In your welcome card on the home page, click **Generate scrobble token**.
2. Click **Copy token** and save it somewhere handy (or paste it straight into your music app). For your security, FediScrobble only stores a cryptographic hash of this token, so the plain token is only shown once. _(If you ever lose it, click **Rotate scrobble token** to create a fresh one.)_

### Step 3: Connect the music apps you already use

Pick whichever app(s) you listen with below:

#### Android: **FediScrobble for Android** _(1-tap sign-in)_

A lightweight, FOSS Android scrobbler built specifically for FediScrobble — featuring 1-tap Chrome Custom Tab sign-in (no manual token pasting required), automatic playback detection, an offline queue, per-app toggles, and quick spin sharing.

1. Install the latest signed APK from [github.com/jcrabapple/fediscrobble-android/releases](https://github.com/jcrabapple/fediscrobble-android/releases) (or track updates via [Obtainium](https://obtainium.imranr.dev/)).
2. Open **FediScrobble**, enter `https://fediscrobble.app` _(or your self-hosted URL)_, and tap **Sign in with Fediverse** — Chrome Custom Tabs pairs your device automatically via PKCE.
3. Grant **Notification Access** when prompted and choose which music players to scrobble under the **Players** tab.

#### Web Browsers: **FediScrobble Browser Extension** _(Chrome, Brave, Edge, Firefox)_

Manifest V3 extension built for FediScrobble ([github.com/jcrabapple/fediscrobble-extension](https://github.com/jcrabapple/fediscrobble-extension)) with automatic playback detection for YouTube Music, Spotify Web, Bandcamp, SoundCloud, Apple Music Web, Tidal, Deezer, Qobuz, YouTube (music-video filtering), and SomaFM — plus live Now Playing popup, Love/Skip, per-site toggles, and an offline queue.

#### macOS, Linux & Windows: **FediScrobble Desktop** _(1-click browser sign-in)_

Lightweight Rust + Tauri system-tray scrobbler ([github.com/jcrabapple/fediscrobble-desktop](https://github.com/jcrabapple/fediscrobble-desktop)) with 1-click Fediverse sign-in, per-player toggles, offline queue, and native OS media detection (D-Bus MPRIS2 on Linux, SMTC on Windows, and Apple Music / Spotify / Swinsian / VOX on macOS).

#### Android / Linux / Windows: **Pano Scrobbler** _(Third-Party)_

Pano Scrobbler scrobbles from Spotify, Apple Music, YouTube Music, Tidal, Bandcamp, local players, and more — and supports FediScrobble's **Scrobbles**, **Following**, **Charts**, **Love**, and **Delete** tabs natively.

1. Open **Pano Scrobbler** and go to **Configure** (gear icon) → **Add a service** → **ListenBrainz**.
2. Choose **Custom server** (or enter custom API URL).
3. For **API URL**, enter: `https://fediscrobble.app` _(or your self-hosted URL)_.
4. For **User token**, paste the scrobble token you copied in Step 2.
5. Save. Play a song and pull down to refresh — your scrobble, charts, and now-playing status will appear in both Pano Scrobbler and FediScrobble.

#### Desktop Web Browsers: **Web Scrobbler** (Chrome, Firefox, Safari, Edge)

Great for scrobbling from browser tabs (YouTube, Bandcamp, SoundCloud, Spotify Web, Apple Music Web, Tidal, Qobuz, Deezer).

1. Install the [Web Scrobbler browser extension](https://web-scrobbler.com/) and open its **Options / Settings** → **Accounts**.
2. Select **ListenBrainz** and enable custom server / API properties:
   - **Server URL / API URL**: `https://fediscrobble.app/1/submit-listens` _(note: if your version asks for the root URL rather than the submit path, enter `https://fediscrobble.app`)_.
   - **User Token**: paste your scrobble token.

#### Self-Hosted Music Servers & Players: **Navidrome, Jellyfin, Symfonium, Feishin, `multi-scrobbler`**

All of these have built-in ListenBrainz support:

1. Open the app's **ListenBrainz** settings.
2. Set the custom **ListenBrainz Server / API URL** to `https://fediscrobble.app` (or `https://fediscrobble.app/1` if the app specifically asks for the `/1` prefix).
3. Paste your FediScrobble token into the **ListenBrainz Token** field and save.

#### **Plex Media Server** _(requires Plex Pass)_

1. On the FediScrobble home page right after generating your token, copy the **Plex webhook** URL:
   `https://fediscrobble.app/api/webhooks/plex?token=YOUR_SCROBBLE_TOKEN`
2. In Plex Web, open **Settings** → **Account** → **Webhooks** → **Add Webhook**, paste that URL, and save. _(FediScrobble automatically tracks music plays and ignores movies/TV episodes.)_

#### **`mpdscribble`, Audacious & Legacy Last.fm Apps** (Audioscrobbler `/2.0/`)

Apps that only speak the classic Last.fm 2.0 protocol can connect to `https://fediscrobble.app/2.0/` using your FediScrobble username and your scrobble token as the password:

```ini
# Example /etc/mpdscribble.conf or ~/.mpdscribble/mpdscribble.conf
[fediscrobble]
url = https://fediscrobble.app/2.0/
username = your_fediscrobble_username
password = YOUR_SCROBBLE_TOKEN
journal = /var/cache/mpdscribble/fediscrobble.journal
```

### Step 4: Turn on "Listening to" pills on your Mastodon profile & posts

To let Fediverse apps like **[Solarium](https://solarium.social)** show your live song on your profile and what you were listening to on new posts:

1. Open **Settings** (`/settings`) in the top navigation bar and choose the **Mastodon pill & embeds** tab.
2. Click **Copy profile link** (it looks like `https://fediscrobble.app/@yourname`).
3. Open **Edit Profile** on Mastodon (or GoToSocial / Sharkey) and add a new **Profile Metadata** row:
   - **Label**: `FediScrobble`
   - **Content**: `https://fediscrobble.app/@yourname`
4. Click **Save Changes**. Because your FediScrobble profile automatically includes a `<link rel="me">` tag pointing back to your Fediverse profile, Mastodon will give that link a **green verified checkmark**, and supporting clients will immediately start showing your listening pills!
   - _(Tip: If your server doesn't support profile metadata fields, you can also write `FediScrobble: https://fediscrobble.app/@yourname` in your bio.)_

### Step 5: Bring in your history, curate your shelf & share collages _(Optional)_

- **Curate your Current rotation** (on your profile page): Add up to 10 albums you're loving right now, with optional short liner notes.
- **Post an album collage or enable Sunday digests** (**Settings → Collage & digest**): Preview a `3×3`, `4×4`, or `5×5` grid, download it as a PNG, post it straight to Mastodon, or check **Enable weekly digest** for an automatic Sunday recap.
- **Import your old Last.fm plays** (**Settings → Import & export**): Upload a Last.fm CSV export or enter your Last.fm username to pull historical plays quietly (imports never spam followers or live streams), or export ListenBrainz JSON / AS2 JSON-LD anytime.
- **Bridge Bluesky / `teal.fm`** (**Settings → Bridges & migration**): Enter your Bluesky handle (plus an ATProto App Password if you want outbound mirroring) to sync `fm.teal.feed.play` plays both ways, or start an ActivityPub `Move` migration.

---

## 3. Guide for Fediverse App & Website Developers

Want to show live **"Listening now"** profile pills and **"Listening to: Artist — Track"** post pills in your Mastodon / GoToSocial web app, iOS app, Android app, or personal blog?

Integration takes about 30 minutes, requires **zero backend changes**, works with **every self-hosted FediScrobble domain**, and degrades cleanly everywhere else.

> Test real endpoints, toggle light/dark pill previews, and copy starter code in the browser at **[fediscrobble.app/developers](https://fediscrobble.app/developers)**.

### How client integration works in plain language

1. **Discover the author's FediScrobble link from data you already have**: Every Mastodon `Account` object already includes `account.fields` (profile metadata) and `account.note` (HTML bio). Look for a `/users/{handle}` or `/@{handle}` URL in a metadata field labeled `FediScrobble` / `Scrobble` / `Listening` / `Now Playing` / `Music` (or on any `fediscrobble.*` host, or preceded by `FediScrobble:` in the bio).
2. **Batch-query timestamps when rendering a timeline**: Collect the `status.created_at` timestamps for visible posts by that author and send **one** `POST https://{origin}/api/v1/actors/{handle}/at` request (up to 50 timestamps per call). For a profile header, call `GET https://{origin}/api/v1/actors/{handle}/now-playing`.
3. **Render a compact pill only when `matched: true` (or `playing: true`)**: If the user wasn't playing music within `±5 minutes` of posting, or if their server times out (`2.5s`), render nothing and fail silently.

### Drop-in MIT starter kits (Web, React/Vue/Svelte, Swift, Kotlin)

- **Web & TypeScript (`packages/fediscrobble-pill`, 0 dependencies)**: Copy [`packages/fediscrobble-pill/index.ts`](packages/fediscrobble-pill/index.ts) straight into your codebase (as **[Solarium](https://github.com/jcrabapple/solarium)** does), or import the hosted browser module from any FediScrobble server (`/sdk/fediscrobble-pill.js`).
- **Swift (iOS / macOS — Ice Cubes, Ivory, Mona)**: Copy [`docs/examples/FediScrobbleClient.swift`](docs/examples/FediScrobbleClient.swift).
- **Kotlin (Android — Tusky, Pachli, Moshidon)**: Copy [`docs/examples/FediScrobbleClient.kt`](docs/examples/FediScrobbleClient.kt).

#### Option A: Zero-build HTML Web Component (`<fediscrobble-pill>`)

Drop this onto any webpage, static blog, or server-rendered template:

```html
<script type="module">
	import { registerFediScrobblePillElement } from 'https://fediscrobble.app/sdk/fediscrobble-pill.js';
	registerFediScrobblePillElement();
</script>

<!-- Live profile pill (omit ts; hides automatically when nothing is playing) -->
<fediscrobble-pill origin="https://fediscrobble.app" handle="jcrabapple"></fediscrobble-pill>

<!-- Post-time pill (pass the post's ISO 8601 timestamp; add hide-artwork to skip cover images) -->
<fediscrobble-pill
	origin="https://fediscrobble.app"
	handle="jcrabapple"
	ts="2026-12-08T17:15:00Z"
></fediscrobble-pill>
```

#### Option B: Headless TypeScript Client (React, Vue, Svelte, Preact)

Automatically coalesces concurrent timeline renders into a single batched HTTP request per author, caches results, and backs off unreachable servers for 60 seconds:

```ts
import {
	FediScrobbleClient,
	discoverFediScrobbleProfile,
	shouldShowPostListeningPill
} from './fediscrobble-pill';

// Create one shared singleton across your app
const fediScrobble = new FediScrobbleClient({
	windowSeconds: 300, // match plays within ±5 minutes of status.created_at
	batchDelayMs: 25, // coalesces visible timeline cards into 1 POST per author
	timeoutMs: 2500, // never blocks rendering if a custom server is offline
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
		if (track) {
			// Render "Listening to: {track.artist} — {track.track}" linking to track.url
		}
	}
}
```

### Recommended user preferences & privacy guardrails for client apps

Because listening pills fetch public JSON from each author's chosen FediScrobble domain, giving readers clear settings builds strong Fediverse trust. `fediscrobble-pill` exports `FediScrobbleUserPreferences` and `DEFAULT_FEDISCROBBLE_PREFERENCES` matching these controls:

| User Preference                                           | What It Controls                                                                                         |
| :-------------------------------------------------------- | :------------------------------------------------------------------------------------------------------- |
| **Enable FediScrobble listening pills** _(master switch)_ | When off, your app makes **zero** external FediScrobble requests anywhere.                               |
| **Show listening pills on posts**                         | Turns post-level pills on or off in timelines.                                                           |
| **Only show on new posts (hide on replies & quotes)**     | Keeps busy reply threads and quote chains uncluttered.                                                   |
| **Show live "Listening now" on profiles**                 | Independent toggle for profile headers.                                                                  |
| **Show album cover artwork**                              | Lets data-saver or strict-CSP users replace remote album art with a local `♫` icon.                      |
| **Only show for accounts I follow**                       | Prevents unknown accounts on Federated/Explore timelines from triggering requests to unfamiliar domains. |
| **Only trust verified links (`rel="me"`)**                | Restricts discovery to Mastodon-verified profile fields (`verified_at != null`), skipping bio links.     |

**Four golden safety rules for every client:**

1. **Never query Direct Messages**: Always skip `status.visibility === 'direct'` (`shouldShowPostListeningPill` enforces this automatically).
2. **Wait for Content Warnings**: If a post has a collapsed CW (`spoiler_text`), wait until the reader expands the post before querying or rendering the pill.
3. **Never leak viewer tokens or post text**: Only send `{ timestamps }` to the author's FediScrobble origin — never send the reader's Mastodon OAuth token or post content.
4. **Sanitize URLs**: Verify `track.url` and `track.cover_url` start with `https://` (or `http://`) before rendering links or `<img>` tags.

For the full wire specification, edge-case rules, and cache headers, see **[docs/fediverse-client-integration.md](docs/fediverse-client-integration.md)**.

---

## 4. Self-Hosting & Server Admin Guide

FediScrobble is designed to be effortless to self-host:

- **Single-user / personal node**: Run it for yourself on a custom domain (`music.yourdomain.com`) by setting `ALLOWED_INSTANCES` or `ADMIN_HANDLES`.
- **Community sidecar for a Mastodon / GoToSocial server**: Run `scrobble.yourcommunity.social` alongside your Fediverse server and set `ALLOWED_INSTANCES=yourcommunity.social` so only members of your community can sign in, while still federating music with everyone else!
- **Open public club**: Leave `ALLOWED_INSTANCES` blank so anyone on any Fediverse server can sign in via OAuth.

### Option A: Docker Compose _(Fastest)_

1. Clone the repository and create your `.env` file:
   ```bash
   git clone https://github.com/jcrabapple/fediscrobble.git
   cd fediscrobble
   cp .env.example .env
   ```
2. Generate two random 32-byte secrets for `ENCRYPTION_KEY` and `CRON_SECRET`:
   ```bash
   openssl rand -hex 32
   openssl rand -hex 32
   ```
3. Edit `.env` and set `PUBLIC_ORIGIN`, `ORIGIN`, `ENCRYPTION_KEY`, and `CRON_SECRET` (see table below).
4. Start the container:
   ```bash
   docker compose up -d --build
   ```

The container automatically applies SQLite schema updates (`drizzle-kit push --force`) on startup, stores your SQLite database in `./data`, runs as an unprivileged user, and exposes port `3042` (mapped in `docker-compose.yml` behind your reverse proxy) with a healthcheck on `/.well-known/fediscrobble`.

### Option B: Node.js 22+ & `systemd` + Caddy or Cloudflare Tunnel

1. Install dependencies and build the production bundle:
   ```bash
   pnpm install --frozen-lockfile
   pnpm build
   ```
2. Configure `.env` with restricted permissions and initialize SQLite:
   ```bash
   cp .env.example .env
   chmod 600 .env
   # Edit .env: set DATABASE_URL, PUBLIC_ORIGIN, ORIGIN, ENCRYPTION_KEY, CRON_SECRET
   pnpm drizzle-kit push --force
   ```
3. Install and enable the user `systemd` unit (listens on `127.0.0.1:3042` by default):
   ```bash
   mkdir -p ~/.config/systemd/user
   cp deploy/systemd/fediscrobble.service ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now fediscrobble.service
   ```
4. Expose `127.0.0.1:3042` over HTTPS using either:
   - **Caddy**: See [`deploy/Caddyfile.example`](deploy/Caddyfile.example) (includes `flush_interval -1` so the live `/api/v1/stream/listens` SSE stream isn't buffered), or
   - **Cloudflare Tunnel**: Point your hostname in `cloudflared` at `http://127.0.0.1:3042`.

### Environment Variables Explained

| Variable                | Required?      | Plain-Language Purpose                                                                                                                                                                                                         |
| :---------------------- | :------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | **Yes**        | File path for the SQLite database (for example `./data/fediscrobble.db` or `/app/data/fediscrobble.db`).                                                                                                                       |
| `PUBLIC_ORIGIN`         | **Yes**        | Your public HTTPS URL with no trailing slash (for example `https://fediscrobble.app`). Used to build ActivityPub actor IDs and OAuth callback URLs.                                                                            |
| `ORIGIN`                | **Yes**        | Must match `PUBLIC_ORIGIN` in production so SvelteKit's Node server trusts incoming HTTPS requests behind your reverse proxy.                                                                                                  |
| `ENCRYPTION_KEY`        | **Yes (prod)** | A 64-character hex secret (`openssl rand -hex 32`) used to encrypt stored OAuth tokens, OAuth client secrets, and ATProto app passwords (`AES-256-GCM`).                                                                       |
| `ALLOWED_INSTANCES`     | Optional       | Comma-separated list of Fediverse domains allowed to sign in (for example `dmv.community,*.example.org`). Leave empty to let any public Fediverse server sign in.                                                              |
| `ADMIN_HANDLES`         | Optional       | Comma-separated Fediverse handles allowed to add or remove instance-wide ActivityPub Music Relays (for example `@you@dmv.community`). Alternatively set `ADMIN_USERNAMES` or `SINGLE_USER_MODE=1` on personal nodes.           |
| `CRON_SECRET`           | Optional       | Secret bearer token if you want an external cron job or [`deploy/systemd/fediscrobble-digest.timer`](deploy/systemd/fediscrobble-digest.timer) to call `POST /api/cron/weekly-digest` (in addition to the built-in scheduler). |
| `LASTFM_API_KEY`        | Optional       | Optional server-wide Last.fm API key so users can import Last.fm history by username without needing their own key.                                                                                                            |
| `SPOTIFY_CLIENT_ID`     | Optional       | Spotify OAuth client ID (with `SPOTIFY_CLIENT_SECRET`) for continuous Spotify streaming sync.                                                                                                                                  |
| `SPOTIFY_CLIENT_SECRET` | Optional       | Spotify OAuth client secret for continuous Spotify streaming sync.                                                                                                                                                             |
| `ADDRESS_HEADER`        | Optional       | Reverse-proxy client-IP header (for example `X-Forwarded-For` or `CF-Connecting-IP`) so SSE rate limiting tracks real clients behind Docker/Caddy/Nginx.                                                                       |
| `XFF_DEPTH`             | Optional       | Trusted proxy hop count for `ADDRESS_HEADER` (defaults to `1`).                                                                                                                                                                |
| `BODY_SIZE_LIMIT`       | Optional       | Max HTTP upload size for Last.fm CSV imports (`12M` recommended in production).                                                                                                                                                |

### Backups

All persistent state (accounts, scrobbles, artwork cache, ActivityPub keys, and Fedify's delivery queue) lives in the single SQLite file at `DATABASE_URL` (`WAL` mode). To back up online without downtime:

```bash
sqlite3 ./data/fediscrobble.db ".backup './data/fediscrobble-backup.db'"
```

---

## 5. Complete API & Protocol Reference

### Public CORS Client Read API (`Access-Control-Allow-Origin: *`)

All public endpoints exclude `followers`-only plays:

| Method & Path                                                    | Description                                                                                 |
| :--------------------------------------------------------------- | :------------------------------------------------------------------------------------------ |
| `GET /.well-known/fediscrobble`                                  | Node capability & endpoint discovery manifest                                               |
| `GET /api/v1/actors/{handle}/now-playing`                        | Live playing track (`playing`, `track`, `artist`, `album`, `cover_url`, `url`)              |
| `GET /api/v1/actors/{handle}/at?ts={iso8601}&window=300`         | Track playing within `±window` seconds (`60–900`) of a post timestamp                       |
| `POST /api/v1/actors/{handle}/at`                                | Batched post-time lookup (`{ timestamps: string[], window?: number }`, up to 50 timestamps) |
| `GET /api/v1/actors/{handle}/top?period=7d\|30d\|all&limit=10`   | Public top artists, albums, tracks (`top_tracks`), and total spin count (`limit` 1–25)      |
| `GET /api/v1/actors/{handle}/badge.svg`                          | Embeddable live SVG listening badge for READMEs and personal websites                       |
| `GET /api/v1/actors/{handle}/collage.png?size=3\|4\|5&period=7d` | Generated PNG album-cover grid (includes `X-Alt-Text` response header)                      |
| `GET /api/v1/taste/compare?a={h1}&b={h2}&period=30d\|all`        | Taste compatibility percentage, shared artists/albums, and recommendations                  |
| `GET /api/v1/stream/listens?replay=5`                            | Real-time Server-Sent Events (SSE) stream of public plays                                   |

### ListenBrainz v1 Compatible API (`/1/*`)

Authenticate write (and owner-scoped read) calls with `Authorization: Token <scrobble_token>` (or `Bearer <scrobble_token>`):

| Method & Path                                     | Description                                                                                                  |
| :------------------------------------------------ | :----------------------------------------------------------------------------------------------------------- |
| `GET /1/validate-token`                           | Validates a scrobble token and returns `{ valid: true, user_name }`                                          |
| `POST /1/submit-listens`                          | Submits `playing_now`, `single`, or `import` batches (up to 1,000 plays/batch) and returns `recording_msid`  |
| `GET /1/user/{username}/listens`                  | Paginated listen history (`?count=`, `?max_ts=`, `?min_ts=`)                                                 |
| `GET /1/user/{username}/playing-now`              | Active playing-now payload in ListenBrainz format                                                            |
| `GET /1/user/{username}/listen-count`             | Total visible listen count (`{ payload: { count } }`)                                                        |
| `GET /1/user/{username}/following`                | Followed local usernames and federated handles (powers Pano Scrobbler's **Following** tab)                   |
| `GET /1/stats/user/{username}/artists`            | Top artists for `?range=this_week\|week\|this_month\|month\|quarter\|half_yearly\|this_year\|year\|all_time` |
| `GET /1/stats/user/{username}/releases`           | Top releases/albums for `?range=...`                                                                         |
| `GET /1/stats/user/{username}/recordings`         | Top tracks/recordings for `?range=...`                                                                       |
| `GET /1/stats/user/{username}/listening-activity` | Daily, monthly, or yearly listening histogram buckets (powers Pano Scrobbler's **Charts** graph)             |
| `POST /1/delete-listen`                           | Deletes a scrobble owned by the token holder (`{ listened_at, recording_msid }`)                             |
| `POST /1/feedback/recording-feedback`             | Loves (`score: 1`), hates (`score: -1`), or clears (`score: 0`) feedback on a track                          |
| `GET /1/feedback/user/{username}/get-feedback`    | Lists loved/rated tracks with full `track_metadata`                                                          |

### Other Scrobble & Federation Endpoints

- **Audioscrobbler 2.0**: `GET/POST /2.0/` (`auth.getMobileSession`, `track.updateNowPlaying`, single & batch `track.scrobble`, `user.getInfo` in XML or JSON).
- **Plex Webhook**: `POST /api/webhooks/plex?token=<scrobble_token>` (`media.play`, `media.resume`, `media.scrobble`).
- **ActivityPub & Discovery**: `/.well-known/webfinger`, `/.well-known/nodeinfo`, `/nodeinfo/2.1`, `/users/{username}` (with `307` ActivityPub content-negotiation redirect from `/@{username}`), `/users/{username}/{inbox,outbox,followers,following,featured,rotation}`, and shared `/inbox`.

---

## 6. Tech Stack & Local Development

- **Web & API**: SvelteKit 3 (TypeScript, Svelte 5 Runes, `@sveltejs/adapter-node`) + Tailwind CSS v4
- **ActivityPub**: Fedify 2.x (`@fedify/fedify`, `@fedify/vocab`, `@fedify/sveltekit`, `@fedify/sqlite`)
- **Database**: SQLite (`WAL` mode, `busy_timeout = 5000`) shared by Drizzle ORM (`better-sqlite3`) and Fedify's `SqliteKvStore` / `SqliteMessageQueue` (`node:sqlite`)
- **Collages**: Satori + `@resvg/resvg-js` + bundled `@fontsource/inter`
- **Additional Web & Mobile features**: Self-service account deletion (`Delete(Person)`), **Boost vs. Native** Mastodon cross-posting choices, continuous **Streaming Sync** (Last.fm, ListenBrainz, Spotify), **ATProto OAuth 2.1 + DPoP** two-way `teal.fm` sync, regex/exact **Edit Rules** (with import toggle & cursor pagination), **Duplicate Cleanup**, personal/community **Tags**, **Obsessions**, annual/monthly/weekly **Listening Reports**, and full **Mobile API** parity (`/api/v1/mobile/*`).
- **Testing & Quality**: Vitest (67 suites, 537 tests against isolated `./data/test.db` with `fileParallelism: false`), `svelte-check`, ESLint, Prettier

```bash
cp .env.example .env
pnpm install
pnpm db:push      # Push Drizzle schema to local SQLite DB
pnpm dev          # Start local dev server on http://localhost:5173
pnpm check        # SvelteKit sync + TypeScript check
pnpm lint         # Prettier + ESLint check
pnpm test         # Run full Vitest unit & integration suite
pnpm build        # Build production Node bundle into build/
```

## License

MIT — see [LICENSE](LICENSE).
