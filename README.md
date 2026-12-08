# FediScrobble

A lightweight, self-hostable ActivityPub music scrobbler and social listening-club app inspired by teal.fm.

## Features

- **Sign in with Fediverse**: Dynamic Mastodon / GoToSocial / Sharkey / Akkoma OAuth (`read:accounts`, `read:follows`, optional `write:statuses`) with zero new passwords.
- **Universal Scrobbling**:
  - ListenBrainz v1 compatible API (`POST /1/submit-listens`, `GET /1/validate-token`) for Pano Scrobbler, Web Scrobbler, Navidrome, Jellyfin, `multi-scrobbler`, etc.
  - Legacy Last.fm Audioscrobbler 2.0 endpoint (`POST/GET /2.0/` supporting `auth.getMobileSession`, `track.updateNowPlaying`, `track.scrobble`, and `user.getInfo`).
  - Plex webhook (`POST /api/webhooks/plex`).
  - +/-120s deduplication, edition-suffix normalization, MusicBrainz + Cover Art Archive + Deezer cover fallback, and manual release cover pinning.
- **Dual-Layer ActivityPub Federation & Bridges**:
  - Structured `Listen(Audio)` activities aligned with `fm.teal.feed.play` + MusicBrainz IDs, with `Public` / `Unlisted` / `Followers-only` scopes and Music Relay fan-out.
  - Human-friendly `Create(Note)` + `Image` posts for one-click **Share Spin** and opt-in **Weekly 3x3 / 4x4 / 5x5 Album Collages** with automatic alt text.
  - Standard ActivityPub `Move` account migration (`alsoKnownAs` + `movedTo` + inbound follower migration).
  - Two-way **ATProto (`fm.teal.feed.play`) <-> ActivityPub** scrobble bridge (outbound PDS mirroring + inbound sync + pulling Bluesky/teal.fm friends into the Listening Room).
- **Social Discovery & Profile Features**:
  - Live **Listening Room** (`/friends`), global **Just Played** ticker, and weekly leaderboards (`/`).
  - **Taste Compatibility** (`/compare` & `GET /api/v1/taste/compare`), **Milestones & Streaks**, and federated **Current Rotation** album crates (`/users/{username}/rotation`).
- **CORS Ecosystem Read API & Client Kit**:
  - `GET /.well-known/fediscrobble`
  - `GET /api/v1/actors/{handle}/now-playing`
  - `GET/POST /api/v1/actors/{handle}/at?ts={iso8601}` (single & batched post-time listening lookup for Fediverse clients)
  - `GET /api/v1/actors/{handle}/top?period=7d|30d|all`
  - `GET /api/v1/actors/{handle}/badge.svg`
  - `GET /api/v1/actors/{handle}/collage.png?size=3|4|5&period=7d|30d|all`
  - `GET /api/v1/taste/compare?a={handleA}&b={handleB}&period=30d|all`
  - `GET /api/v1/stream/listens` (public Server-Sent Events stream)
  - Open-source MIT client kit: [`packages/fediscrobble-pill`](packages/fediscrobble-pill) (`<fediscrobble-pill>` Web Component + auto-batching SDK, also served at `/sdk/fediscrobble-pill.js`) and [`docs/fediverse-client-integration.md`](docs/fediverse-client-integration.md) spec.
- **Import & Data Portability**:
  - Last.fm CSV & API historical importer (`POST /api/import/lastfm`, quiet import without spamming followers).
  - One-click full export in ListenBrainz JSON and ActivityStreams 2.0 JSON-LD (`GET /api/export`).

## Development

```bash
cp .env.example .env
pnpm install
pnpm db:push
pnpm dev
```

## Verification

```bash
pnpm check
pnpm lint
pnpm test
pnpm build
```

## Deployment

### Docker (single container)

```bash
docker compose up -d --build
```

### systemd user service + Caddy

1. Build the Node server: `pnpm install --frozen-lockfile && pnpm build`
2. Configure `.env` (set `PUBLIC_ORIGIN`, `ORIGIN`, `DATABASE_URL`, and optionally `ADMIN_USERNAMES`, `CRON_SECRET`, `LASTFM_API_KEY`).
3. Install `deploy/systemd/fediscrobble.service` into `~/.config/systemd/user/` and enable it:
   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now fediscrobble.service
   ```
4. Proxy `fediscrobble.snakepit.us` to `127.0.0.1:3042` using `deploy/Caddyfile.example` or a Cloudflare Tunnel.
