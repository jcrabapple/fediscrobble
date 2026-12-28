# FediScrobble Web: Feature-Parity Audit & Implementation Spec (vs Last.fm + teal.fm)

- **Repository**: `/home/jason/projects/fediscrobble` (`jcrabapple/fediscrobble`)
- **Audited Commit**: `master` @ `1de2e5c` (2026-12-27)
- **Open PRs Audited**: PR #37 (`Add inline listening activity chart, entity filters, and paginated chart drawers`), PR #38 (`Add PATCH /api/v1/mobile/scrobbles/[id] endpoint for mobile scrobble edits`)
- **Runtime Baseline**: SvelteKit 3 (`@sveltejs/adapter-node`), Svelte 5 runes, Tailwind CSS v4, Fedify 2.4.6, Drizzle ORM 0.45.4, `better-sqlite3` 13.2.0 (SQLite 3.54.1, WAL + `busy_timeout = 5000`, `ENABLE_FTS5=1`).
- **Binding Scope**: Authoritative contract for **Web Wave 1**, **Web Wave 2**, and downstream **FediScrobble Android** (`PARITY-ANDROID-SPEC.md`) API consumers.

---

## 1. Open PR Coordination & Conflict Analysis

Two open PRs target `1de2e5c` and are both `MERGEABLE` with zero file overlap between them:

| PR      | Head Branch                                         | Files Touched                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Overlap / Coordination                                                                                                                                                                                                                                                                                                                                       |
| :------ | :-------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#37** | `stitch/add-activity-chart-filters-drawers-jm1-...` | `src/lib/listening-activity.ts` (NEW), `src/lib/listening-activity.test.ts` (NEW), `src/lib/components/ListeningActivityChart.svelte` (NEW), `src/lib/components/TopChartDrawer.svelte` (NEW), `src/routes/users/[identifier]/charts/+server.ts` (NEW), `src/lib/server/scrobble.ts`, `src/routes/layout.css`, `src/routes/users/[identifier]/+page.server.ts`, `src/routes/users/[identifier]/+page.svelte`, `src/routes/users/[identifier]/profile-actions.test.ts` | **Merge before Web Wave 1.** Touches `scrobble.ts`, profile `+page.{server.ts,svelte}`, and `layout.css`. Wave 1 links chart rows/cards to entity pages and timestamps to listen permalinks. Wave 2 extends `getProfileChartPage()` and `TopChartDrawer.svelte` with rank deltas.                                                                            |
| **#38** | `stitch/tag-rules-and-mobile-scrobble-edit-jm1-...` | `src/routes/api/v1/mobile/scrobbles/[id]/+server.ts` (NEW), `src/lib/server/mobile.test.ts`                                                                                                                                                                                                                                                                                                                                                                           | **Merge before Web Wave 2** (no overlap with Wave 1). Note: despite the branch name `tag-rules-and-mobile-scrobble-edit`, the diff adds only `PATCH /api/v1/mobile/scrobbles/[id]` calling `updateScrobbleMetadata()`. Wave 2 extends `updateScrobbleMetadata()` and this route backward-compatibly with optional MBID/ISRC/rule fields and ATProto/AP sync. |

**Rule**: Merge PR #37 and PR #38 into `master` before cutting Web Wave 1 branches, or rebase Wave 1 onto both PRs. Do not reimplement listening activity buckets, `?artist=`/`?release=`/`?track=` profile filters, `TopChartDrawer`, or basic `PATCH /api/v1/mobile/scrobbles/[id]`.

---

## 2. Full Feature-Parity Gap Matrix

Status values: `Shipped` | `In PR #37` | `In PR #38` | `Missing` | `Deferred/Won't-Do`.

### 2.1 Last.fm Parity

| Feature                                                                                                                                                                                                                                                                                      | Source                              | Status                | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------- | :-------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Artist entity page (`/artist/[artist]`): stats, top listeners, top albums, top tracks, bio/wiki summary, image, tags, recent plays                                                                                                                                                           | Last.fm + teal.fm                   | **Missing**           | No route under `src/routes/artist/`. PR #37 adds profile-scoped `?artist=` filter only (`src/routes/users/[identifier]/+page.server.ts`).                                                                                                                                                                                                                                                                                                                                            |
| Album entity page (`/album/[artist]/[album]`): stats, top listeners, tracklist/top tracks, release year, cover art, wiki summary, tags, recent plays                                                                                                                                         | Last.fm + teal.fm                   | **Missing**           | No route under `src/routes/album/`. PR #37 adds profile-scoped `?release=` filter only.                                                                                                                                                                                                                                                                                                                                                                                              |
| Track entity page (`/track/[artist]/[track]`): stats, top listeners, album/release links, duration, MBID/ISRC, wiki summary, tags, love count, recent plays                                                                                                                                  | Last.fm + teal.fm                   | **Missing**           | No route under `src/routes/track/`. PR #37 adds profile-scoped `?track=` filter only.                                                                                                                                                                                                                                                                                                                                                                                                |
| Personal tags (add/remove tags on artist, album, track)                                                                                                                                                                                                                                      | Last.fm                             | **Missing**           | No `user_tags` table in `src/lib/server/db/schema.ts`; no tag routes under `src/routes/api/`.                                                                                                                                                                                                                                                                                                                                                                                        |
| Folksonomy tag clouds, `/tags`, `/tag/[tag]`, `/users/[identifier]/tags`, and Tag API                                                                                                                                                                                                        | Last.fm                             | **Missing**           | No tag routes or aggregation queries in `src/lib/server/`.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Profile library text search (`?q=` across artist, track, album)                                                                                                                                                                                                                              | Last.fm                             | **Shipped**           | `src/lib/server/scrobble.ts:1222-1243`, `src/routes/users/[identifier]/+page.svelte:1181-1189`.                                                                                                                                                                                                                                                                                                                                                                                      |
| Profile date range filter (`from`, `to`), jump-to-date (`jump_date`), cursor pagination (`max_ts`, `min_ts`, `jump=oldest`)                                                                                                                                                                  | Last.fm                             | **Shipped**           | `src/routes/users/[identifier]/+page.server.ts:140-197,260-285`, `src/routes/users/[identifier]/+page.svelte:1191-1228,1636-1716`.                                                                                                                                                                                                                                                                                                                                                   |
| Profile exact entity filter links (`?artist=`, `?release=`, `?track=`) + paginated `View all` chart drawers (25/page, up to 1,000)                                                                                                                                                           | Last.fm                             | **In PR #37**         | `src/lib/server/scrobble.ts`, `src/routes/users/[identifier]/charts/+server.ts`, `src/lib/components/TopChartDrawer.svelte`.                                                                                                                                                                                                                                                                                                                                                         |
| Library month/year quick-jump calendar index (active months/years with counts)                                                                                                                                                                                                               | Last.fm                             | **Missing**           | Profile currently provides `<input type="date">` jump only (`src/routes/users/[identifier]/+page.svelte:1682-1691`), no month/year breakdown or quick-jump selector.                                                                                                                                                                                                                                                                                                                 |
| Global search across public scrobbles, entities (artists/albums/tracks), tags, and listeners                                                                                                                                                                                                 | Last.fm + teal.fm                   | **Missing**           | No `/search` route or `/api/v1/search` endpoint.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Inline time-bucketed listening activity bar chart (day/week/month/year) on profile                                                                                                                                                                                                           | Last.fm                             | **In PR #37**         | `src/lib/listening-activity.ts`, `src/lib/components/ListeningActivityChart.svelte`.                                                                                                                                                                                                                                                                                                                                                                                                 |
| Scrobble clock (hour-of-day 0-23) and day-of-week (Sun-Sat) histograms                                                                                                                                                                                                                       | Last.fm                             | **Missing**           | `src/lib/server/listenbrainz.ts:641-759` and PR #37 bucket by calendar date only; no hour-of-day or day-of-week aggregation.                                                                                                                                                                                                                                                                                                                                                         |
| Period-over-period rank change indicators (`rank_delta`, `prev_rank`, `play_delta`, `is_new`)                                                                                                                                                                                                | Last.fm                             | **Missing**           | `getProfileStats()` (`src/lib/server/scrobble.ts:1377-1419`) and PR #37 `getProfileChartPage()` query single period only.                                                                                                                                                                                                                                                                                                                                                            |
| Period discovery stats (new artists/albums/tracks first played in period + discovery rate)                                                                                                                                                                                                   | Last.fm                             | **Missing**           | `getActorMilestonesAndStreaks()` (`src/lib/server/taste.ts:357-360,452-456`) returns up to 5 new artist names in the last 7d only; no period-scoped counts for new artists/albums/tracks.                                                                                                                                                                                                                                                                                            |
| Interactive Weekly / Monthly / Year-in-Review reports (`/users/[identifier]/reports`, `/reports/[year]`)                                                                                                                                                                                     | Last.fm                             | **Missing**           | Only static PNG album collages (`src/lib/server/collage.ts`) and Sunday collage auto-digest (`src/lib/server/scheduler.ts:171-247`) exist.                                                                                                                                                                                                                                                                                                                                           |
| Pinned featured item (single album/track/artist) + AP `/featured` collection                                                                                                                                                                                                                 | Last.fm + teal.fm                   | **Shipped**           | `src/lib/server/db/schema.ts:17`, `src/routes/api/settings/featured/+server.ts:8-42`, `src/lib/server/federation.ts:1021-1041`, `src/routes/users/[identifier]/+page.svelte:670-747`.                                                                                                                                                                                                                                                                                                |
| Track obsessions (7-day active obsession, obsession history, 1-click "Set as obsession" on track/spin, mobile API)                                                                                                                                                                           | Last.fm                             | **Missing**           | `actors.featuredItemJson` stores a single free-text pin with no history, expiry, track key link, or mobile endpoint.                                                                                                                                                                                                                                                                                                                                                                 |
| Pairwise taste compatibility score + recommendations from one listener (`/compare`, `GET /api/v1/taste/compare`)                                                                                                                                                                             | Last.fm                             | **Shipped**           | `src/lib/server/taste.ts:136-294`, `src/routes/compare/+page.{server.ts,svelte}`, `src/routes/api/v1/taste/compare/+server.ts`.                                                                                                                                                                                                                                                                                                                                                      |
| Neighbors / similar listeners discovery + multi-neighbor personalized recommendations                                                                                                                                                                                                        | Last.fm                             | **Missing**           | `computeTasteCompatibility()` requires two explicit handles; no automated top-N neighbor discovery or aggregated recs.                                                                                                                                                                                                                                                                                                                                                               |
| Shoutbox / profile & entity comments                                                                                                                                                                                                                                                         | Last.fm                             | **Deferred/Won't-Do** | **Rationale**: FediScrobble's two-layer federation model routes human conversation through Mastodon/GoToSocial replies on opt-in Layer B `Note` shares (`src/lib/server/federation.ts:891-934`). Adding unmoderated local shoutboxes on every profile and entity page creates spam/harassment moderation burden, breaks the low-noise listening-club identity, and duplicates Fediverse replies. Revisit only if scoped to federated reply-thread embeds on explicit shared `Note`s. |
| Single-scrobble inline metadata edit (web)                                                                                                                                                                                                                                                   | Last.fm + teal.fm                   | **Shipped**           | `src/lib/server/scrobble.ts:825-925`, `src/routes/users/[identifier]/+page.server.ts:475-543`, `src/routes/users/[identifier]/+page.svelte:1472-1630`.                                                                                                                                                                                                                                                                                                                               |
| Single-scrobble metadata edit API (mobile `PATCH /api/v1/mobile/scrobbles/[id]`)                                                                                                                                                                                                             | Last.fm                             | **In PR #38**         | `src/routes/api/v1/mobile/scrobbles/[id]/+server.ts`, `src/lib/server/mobile.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                               |
| Bulk metadata edit (rewrite all matching scrobbles in one action)                                                                                                                                                                                                                            | Last.fm                             | **Missing**           | `updateScrobbleMetadata()` (`src/lib/server/scrobble.ts:825-925`) edits one row by `scrobbleId` only.                                                                                                                                                                                                                                                                                                                                                                                |
| Auto-correct / remembered edit rules (auto-apply saved exact edits to future scrobbles)                                                                                                                                                                                                      | Last.fm                             | **Missing**           | No `edit_rules` table or pre-insert transform in `recordScrobble()` (`src/lib/server/scrobble.ts:680-798`).                                                                                                                                                                                                                                                                                                                                                                          |
| Regex cleanup & metadata extraction rules (user-defined ordered regex rules + dry-run test + retroactive apply)                                                                                                                                                                              | Last.fm (Pano/Web Scrobbler parity) | **Missing**           | Only hardcoded edition-suffix stripping for normalized keys exists (`src/lib/server/metadata.ts:5-16,59-80`); raw fields are untouched and not user-configurable.                                                                                                                                                                                                                                                                                                                    |
| Single scrobble delete (web + ListenBrainz `/1/delete-listen` with AP `Delete` + ATProto `deleteRecord`)                                                                                                                                                                                     | Last.fm + teal.fm                   | **Shipped**           | `src/lib/server/listenbrainz.ts:761-833`, `src/routes/users/[identifier]/+page.server.ts:358-406`.                                                                                                                                                                                                                                                                                                                                                                                   |
| Batch delete scrobbles (multi-select UI + bulk delete endpoint with AP/ATProto fan-out)                                                                                                                                                                                                      | Last.fm                             | **Missing**           | Only single-item delete form action exists (`src/routes/users/[identifier]/+page.svelte:1384-1466`).                                                                                                                                                                                                                                                                                                                                                                                 |
| Multi-format history import (Last.fm CSV/API, ListenBrainz JSON/JSONL, Spotify JSON, PanoScrobbler JSON/JSONL, Maloja JSON)                                                                                                                                                                  | Last.fm                             | **Shipped**           | `src/lib/import-parsers.ts:1-40`, `src/routes/api/import/batch/+server.ts`, `src/routes/api/import/lastfm/+server.ts`.                                                                                                                                                                                                                                                                                                                                                               |
| Archive export: ListenBrainz JSON & ActivityStreams 2.0 JSON-LD                                                                                                                                                                                                                              | Last.fm                             | **Shipped**           | `src/lib/server/portability.ts:364-508`, `src/routes/api/export/+server.ts:1-36`.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Archive export: CSV (RFC 4180, Last.fm-compatible) & JSONL (NDJSON)                                                                                                                                                                                                                          | Last.fm                             | **Missing**           | `src/routes/api/export/+server.ts:10-11` accepts only `activitystreams` or `listenbrainz`.                                                                                                                                                                                                                                                                                                                                                                                           |
| Audioscrobbler `/2.0/` core (`auth.getMobileSession`, `track.updateNowPlaying`, `track.scrobble`, `user.getInfo`)                                                                                                                                                                            | Last.fm                             | **Shipped**           | `src/lib/server/audioscrobbler.ts:185-393`, `src/routes/2.0/+server.ts:1-66`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Audioscrobbler `/2.0/` read/love/tag gaps (`track.love`, `track.unlove`, `user.getRecentTracks`, `user.getLovedTracks`, `user.getTop{Artists,Albums,Tracks}`, `user.getFriends`, `user.getPersonalTags`, `{artist,album,track}.getInfo`, `{artist,album,track}.{addTags,removeTag,getTags}`) | Last.fm                             | **Missing**           | `src/lib/server/audioscrobbler.ts:392` returns error code 3 for all other methods; `src/routes/2.0/+server.ts:57` rejects GET for every method except `user.getinfo`.                                                                                                                                                                                                                                                                                                                |
| Audioscrobbler `/2.0/` legacy web-auth MD5 `api_sig` flow (`auth.getToken`, `auth.getSession`)                                                                                                                                                                                               | Last.fm                             | **Deferred/Won't-Do** | **Rationale**: FediScrobble uses passwordless Fediverse OAuth + scrobble tokens (`auth.getMobileSession` accepts username + scrobble token, `audioscrobbler.ts:64-97`). Shared-secret MD5 `api_sig` is obsolete and unneeded by modern clients (`mpdscribble`, Audacious, Pano Scrobbler, Web Scrobbler).                                                                                                                                                                            |
| ListenBrainz `/1/*` core (`validate-token`, `submit-listens`, `user/{u}/{listens,playing-now,listen-count,following}`, `stats/user/{u}/{artists,releases,recordings,listening-activity}`, `delete-listen`, `feedback/{recording-feedback,user/{u}/get-feedback}`)                            | Last.fm / ListenBrainz              | **Shipped**           | `src/routes/1/**/+server.ts`, `src/lib/server/listenbrainz.ts:1-1239`.                                                                                                                                                                                                                                                                                                                                                                                                               |
| ListenBrainz `/1/*` metadata & stats gaps (`artist_mbids`, `isrc`, `origin_url`, `media_player` in `submit-listens` & `buildTrackMetadata`; `user/{u}/followers`; `stats/user/{u}/daily-activity`; `stats/sitewide/{artists,releases,recordings}`)                                           | ListenBrainz / Android              | **Missing**           | `src/routes/1/submit-listens/+server.ts:22-29,163-180` drops `artist_mbids`, `isrc`, `origin_url`, `media_player`; `src/lib/server/listenbrainz.ts:101,111` hardcodes `artist_mbids: null`; `src/routes/1/stats/user/[username]/[metric]/+server.ts:19-26` allows only 4 metrics.                                                                                                                                                                                                    |
| ListenBrainz JSPF playlists, Troi recommendation engine, MessyBrainz batch mapper                                                                                                                                                                                                            | ListenBrainz                        | **Deferred/Won't-Do** | **Rationale**: Heavyweight MusicBrainz/Postgres/Python batch infrastructure outside FediScrobble's single-Node/SQLite architecture.                                                                                                                                                                                                                                                                                                                                                  |
| Mobile REST API core (`home`, `token`, `logout`, `visibility`, `share-spin`)                                                                                                                                                                                                                 | Android parity                      | **Shipped**           | `src/routes/api/v1/mobile/{home,token,logout,visibility,share-spin}/+server.ts`.                                                                                                                                                                                                                                                                                                                                                                                                     |
| Mobile REST API parity endpoints (tags, edit rules, bulk edit/delete, search, entity info, chart deltas, activity, random picker, friends live/stats, obsession)                                                                                                                             | Android parity (`t_4e2ff613`)       | **Missing**           | None exist under `src/routes/api/v1/mobile/` or `src/routes/api/v1/` yet.                                                                                                                                                                                                                                                                                                                                                                                                            |

### 2.2 teal.fm Parity

| Feature                                                                                                                                                            | Source       | Status                | Evidence                                                                                                                                                                                                                                                               |
| :----------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------- | :-------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ATProto dual-read inbound sync (`fm.teal.feed.play` + `fm.teal.alpha.feed.play`) with cursor pagination & echo-loop guard                                          | teal.fm      | **Shipped**           | `src/lib/server/atproto.ts:17-19,210-279,584-669`.                                                                                                                                                                                                                     |
| ATProto outbound `createRecord` (`fm.teal.feed.play`) + `deleteRecord` on single delete                                                                            | teal.fm      | **Shipped**           | `src/lib/server/atproto.ts:404-580`, `src/lib/server/listenbrainz.ts:827-829`.                                                                                                                                                                                         |
| ATProto `fm.teal.feed.play` full field fidelity (`artists[].artistMbId`, `trackMbId`, `isrc`, `originUrl`, `mediaPlayer`)                                          | teal.fm      | **Missing**           | `src/lib/server/atproto.ts:26-38,62-75` omits `artistMbId`, `trackMbId`, `isrc`, `originUrl`; `scrobbles` schema lacks those columns (`src/lib/server/db/schema.ts:186-208`).                                                                                          |
| ATProto two-way PDS `updatePlay` (`com.atproto.repo.putRecord`) on scrobble edit + twin sync (`fm.teal.feed.play` & `fm.teal.alpha.feed.play`) on edit/delete      | teal.fm      | **Missing**           | `updateScrobbleMetadata()` (`src/lib/server/scrobble.ts:825-925`) never calls PDS `putRecord` or AP `Update(Listen)`; `deleteAtProtoPlayRecord()` (`src/lib/server/atproto.ts:509-580`) deletes only one URI and ignores alpha twins.                                  |
| ATProto live now-playing status record (`fm.teal.actor.status`)                                                                                                    | teal.fm      | **Deferred/Won't-Do** | **Rationale**: `fm.teal.actor.status` is still evolving in teal.fm lexicons and requires frequent PDS writes (`putRecord` every 3-4 min) that burn PDS rate limits and app-password sessions. Revisit once teal.fm stabilizes the status lexicon and OAuth/DPoP lands. |
| ActivityPub `Listen` JSON-LD object at `/users/{identifier}/listens/{id}`                                                                                          | teal.fm / AP | **Shipped**           | `src/lib/server/federation.ts:852-889`.                                                                                                                                                                                                                                |
| Permanent HTML single-listen pages (`/users/[identifier]/listens/[id]`, `/@[identifier]/listens/[id]`, `/listen/[actor]/[rkey]`) + clickable timestamps everywhere | teal.fm      | **Missing**           | No SvelteKit route exists at `src/routes/users/[identifier]/listens/[id]/` or `src/routes/listen/[actor]/[rkey]/`; timestamps in `+page.svelte:620-622` and `users/[identifier]/+page.svelte:1298` are plain text `<span>`/`<p>`.                                      |
| Homepage live "Just played" SSE stream + "Pause live" toggle (latest 20)                                                                                           | teal.fm      | **Shipped**           | `src/routes/+page.svelte:40-112,538-627`, `src/routes/api/v1/stream/listens/+server.ts`.                                                                                                                                                                               |
| Global `/listens` paginated feed with live SSE pause/resume toggle + buffered-new count + actor/text filter                                                        | teal.fm      | **Missing**           | No `src/routes/listens/` route; `/` is capped at 20 items (`src/lib/server/social.ts:77`) with no pagination.                                                                                                                                                          |
| Global leaderboard periods (`today`, `week`, `month`, `all_time`)                                                                                                  | teal.fm      | **Missing**           | `getGlobalDiscovery()` (`src/lib/server/social.ts:54-180`) hardcodes `weekAgo` (`7d`) with no period switcher or `/api/v1/leaderboard` endpoint.                                                                                                                       |
| Listen editor with MusicBrainz linker (recording/release/artist search, MBID or `musicbrainz.org` URL paste, ISRC lookup, release picking, credited artists)       | teal.fm      | **Missing**           | Inline edit panel (`src/routes/users/[identifier]/+page.svelte:1546-1592`) and `ManualScrobbleModal.svelte` have plain text inputs only; no MusicBrainz search/lookup UI or endpoint.                                                                                  |
| Global handle & entity search typeahead (header + `/compare`)                                                                                                      | teal.fm      | **Missing**           | `src/routes/+layout.svelte:53-143` has no search bar; `src/routes/compare/+page.svelte` has plain text handle inputs with no autocomplete.                                                                                                                             |

---

## 3. Drizzle Schema Additions & Migration Strategy

### 3.1 SQLite WAL & `drizzle-kit push` Compatibility Rules

- Production (`deploy/systemd/fediscrobble.service` and `deploy/entrypoint.sh`) applies schema changes automatically via `pnpm drizzle-kit push --force` with `tablesFilter: ['!fedify_*']` (`drizzle.config.ts:9`).
- Every schema change below is **strictly additive** (nullable columns or columns with explicit defaults, new tables, new indexes). Zero destructive column drops or table rebuilds.
- **No unmanaged SQLite FTS5 virtual tables**: Although `better-sqlite3` 13.2.0 compiles with `ENABLE_FTS5=1` (verified against SQLite 3.54.1), unmanaged FTS5 tables would conflict with `drizzle-kit push --force` unless every shadow table (`*_data`, `*_idx`, `*_content`, `*_docsize`, `*_config`) is excluded in `tablesFilter`. Instead, all entity and search lookups use normalized-key B-tree composite indexes (`normalized_artist_key`, `normalized_track_key`, `releases.normalized_key`, `user_tags.normalized_tag`, `actors.handle`), keeping single-command `db:push` idempotent and WAL-safe.
- All multi-row writes (bulk edit, bulk delete, rule application) must execute inside `db.transaction(..., { behavior: 'immediate' })` to avoid `SQLITE_BUSY` upgrade deadlocks under WAL mode.

### 3.2 Additions to Existing `scrobbles` Table (`src/lib/server/db/schema.ts`)

Add the following nullable columns to `scrobbles`:

```ts
artistMbidsJson: text('artist_mbids_json'), // JSON: Array<{ name: string; mbid?: string | null }>
trackMbId: text('track_mbid'),              // MusicBrainz track MBID (fm.teal.feed.play.trackMbId)
isrc: text('isrc'),                         // 12-char uppercase ISRC (fm.teal.feed.play.isrc)
originUrl: text('origin_url'),              // Sanitized https:// track URL (fm.teal.feed.play.originUrl)
mediaPlayer: text('media_player'),          // Player/service display name (e.g. 'Spotify', 'Symfonium')
atprotoAlphaUri: text('atproto_alpha_uri'), // Twin at://did/fm.teal.alpha.feed.play/rkey when present
updatedAt: integer('updated_at', { mode: 'timestamp_ms' }),
```

Add the following indexes to `scrobbles`:

```ts
// Wave 1: global entity pages, leaderboards, typeahead prefix search
index('scrobbles_vis_artist_time_idx').on(table.visibility, table.normalizedArtistKey, table.listenedAt),
index('scrobbles_vis_track_time_idx').on(table.visibility, table.normalizedTrackKey, table.listenedAt),
index('scrobbles_vis_release_time_idx').on(table.visibility, table.releaseId, table.listenedAt),
// Wave 2: ISRC lookup & ATProto alpha twin resolution
index('scrobbles_isrc_idx').on(table.isrc),
uniqueIndex('scrobbles_atproto_alpha_uri_idx').on(table.atprotoAlphaUri),
```

### 3.3 New Table: `entity_metadata` (Wave 1)

Caches keyless MusicBrainz + Wikimedia REST API summaries, images, external URLs, and MusicBrainz community tags for `/artist/*`, `/album/*`, and `/track/*` (14-day TTL for hits, 3-day TTL for misses).

```ts
export const entityMetadata = sqliteTable(
	'entity_metadata',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		entityType: text('entity_type').notNull(), // 'artist' | 'album' | 'track'
		normalizedKey: text('normalized_key').notNull(), // artistKey | artistKey::albumKey | artistKey::trackKey
		displayName: text('display_name').notNull(),
		secondaryName: text('secondary_name').notNull().default(''), // artistName for album/track
		mbid: text('mbid'), // artist MBID, release-group MBID, or recording MBID
		summary: text('summary'), // Plain text excerpt, <= 1200 chars, stripped HTML
		summarySource: text('summary_source'), // 'wikipedia' | 'musicbrainz' | null
		summaryUrl: text('summary_url'), // Canonical attribution link (https:// only)
		imageUrl: text('image_url'), // Sanitized https:// image URL
		externalUrlsJson: text('external_urls_json').notNull().default('{}'),
		mbTagsJson: text('mb_tags_json').notNull().default('[]'), // JSON string[] of MB community tags
		fetchedAt: integer('fetched_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		uniqueIndex('entity_metadata_type_key_idx').on(table.entityType, table.normalizedKey),
		index('entity_metadata_mbid_idx').on(table.mbid)
	]
);
```

### 3.4 New Table: `user_tags` (Wave 2)

Stores personal tags per actor and entity, aggregated into folksonomy tag clouds for public/unlisted tags while keeping `followers`-only tags private.

```ts
export const userTags = sqliteTable(
	'user_tags',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		entityType: text('entity_type').notNull(), // 'artist' | 'album' | 'track'
		normalizedEntityKey: text('normalized_entity_key').notNull(),
		entityArtistName: text('entity_artist_name').notNull(),
		entityName: text('entity_name').notNull(), // artist, album, or track display name
		tag: text('tag').notNull(), // Display tag, trimmed, 1..48 chars
		normalizedTag: text('normalized_tag').notNull(), // lowercase, collapsed whitespace/hyphens
		visibility: text('visibility').notNull().default('public'), // 'public' | 'unlisted' | 'followers'
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [
		uniqueIndex('user_tags_actor_entity_tag_idx').on(
			table.actorId,
			table.entityType,
			table.normalizedEntityKey,
			table.normalizedTag
		),
		index('user_tags_entity_vis_idx').on(
			table.entityType,
			table.normalizedEntityKey,
			table.visibility
		),
		index('user_tags_norm_tag_vis_idx').on(table.normalizedTag, table.visibility),
		index('user_tags_actor_vis_tag_idx').on(table.actorId, table.visibility, table.normalizedTag)
	]
);
```

### 3.5 New Table: `edit_rules` (Wave 2)

Stores per-user remembered exact metadata rewrites (`kind = 'exact'`) and ordered ReDoS-safe regex cleanup / capture-group extraction rules (`kind = 'regex'`). Max 250 rules per actor (50 regex, 200 exact).

```ts
export const editRules = sqliteTable(
	'edit_rules',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		kind: text('kind').notNull(), // 'exact' | 'regex'
		name: text('name').notNull().default(''),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
		priority: integer('priority').notNull().default(100), // Lower runs first; regex default 100, exact default 200
		matchArtist: text('match_artist'), // Normalized artist key (exact mode)
		matchTrack: text('match_track'), // Normalized track key (exact mode)
		matchAlbum: text('match_album'), // Optional normalized album key (exact mode; null = any)
		regexPattern: text('regex_pattern'), // Max 200 chars, static ReDoS validated
		regexFlags: text('regex_flags').notNull().default('i'), // Subset of 'i', 'u'
		regexFieldsJson: text('regex_fields_json').notNull().default('["track","album"]'), // JSON: ('track'|'artist'|'album')[]
		extractMode: integer('extract_mode', { mode: 'boolean' }).notNull().default(false), // Named groups (?<artist>...)(?<track>...)(?<album>...)
		replaceArtist: text('replace_artist'), // null = unchanged
		replaceTrack: text('replace_track'), // null = unchanged
		replaceAlbum: text('replace_album'), // null = unchanged, '' = clear album
		matchCount: integer('match_count').notNull().default(0),
		lastMatchedAt: integer('last_matched_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [
		index('edit_rules_actor_enabled_prio_idx').on(table.actorId, table.enabled, table.priority),
		index('edit_rules_actor_exact_idx').on(
			table.actorId,
			table.kind,
			table.matchArtist,
			table.matchTrack
		)
	]
);
```

### 3.6 New Table: `obsessions` (Wave 2)

Tracks active (7-day window) and historical pinned track obsessions. Setting an active obsession also mirrors it into `actors.featuredItemJson` (`type: 'track'`) and broadcasts an ActivityPub `Update(Person)`. Clearing/ending sets `endedAt = now` and clears `actors.featuredItemJson` if it matches.

```ts
export const obsessions = sqliteTable(
	'obsessions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		trackName: text('track_name').notNull(),
		artistName: text('artist_name').notNull(),
		albumName: text('album_name').notNull().default(''),
		normalizedTrackKey: text('normalized_track_key').notNull(),
		releaseId: text('release_id').references(() => releases.id, { onDelete: 'set null' }),
		recordingMbid: text('recording_mbid'),
		reason: text('reason').notNull().default(''), // Optional note, <= 200 chars
		visibility: text('visibility').notNull().default('public'),
		startedAt: integer('started_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		endedAt: integer('ended_at', { mode: 'timestamp_ms' })
	},
	(table) => [
		index('obsessions_actor_started_idx').on(table.actorId, table.startedAt),
		index('obsessions_track_vis_idx').on(table.normalizedTrackKey, table.visibility)
	]
);
```

### 3.7 Account Prefs Extensions (`local_accounts.prefs_json`, zero migration)

Extend `AccountPrefs` (`src/lib/server/scheduler.ts:19-21`) with:

- `hideFromNeighbors: boolean` (default `false`; reachable opt-out toggle in `/settings?tab=privacy` so users can opt out of appearing in other listeners' Neighbors results).
- `applyEditRulesOnImport: boolean` (default `false`; reachable toggle in `/settings?tab=rules`).

---

## 4. Exact HTTP & API Contracts

### Conventions & Security Invariants

- **Auth**:
  - Cookie web routes (`/api/*` outside `/api/v1/*`): check `locals.user`, CSRF Origin verified automatically by `src/hooks.server.ts:158-164`.
  - Mobile token routes (`/api/v1/mobile/*`): `requireMobileAuth(request, url)` (`Authorization: Token <token>` or `Bearer <token>`), CSRF-exempt (`hooks.server.ts:112`), **must** return `PRIVATE_NO_STORE` (`Cache-Control: private, no-store`).
  - Public CORS read routes (`/api/v1/*` outside `/mobile/*`): include `CORS_HEADERS` + `OPTIONS` preflight handler. When an endpoint optionally accepts `Authorization` or session cookies to enrich viewer-specific fields (`viewer_plays`, `scope=me`, `followers`-only plays), return `Cache-Control: private, no-store` and `Vary: Authorization, Cookie` whenever authenticated; otherwise return `Cache-Control: public, max-age=60`.
- **Visibility**: `followers`-only scrobbles, tags, and obsessions must **never** leak to unauthenticated callers, non-accepted followers, global leaderboards, global `/listens`, entity global counts, or public search.
- **URL Safety**: All external artwork, wiki, and `origin_url` values must pass `normalizeArtworkUrl()` or `assertPublicHttpUrl()` (`https://` only, private/loopback IPs rejected).

### 4.1 Wave 1 Endpoints

#### A. Entity Info API (Web + Android)

- `GET /api/v1/entities/artist/[artist]`
- `GET /api/v1/entities/album/[artist]/[album]`
- `GET /api/v1/entities/track/[artist]/[track]`
- **Path decoding**: URL-decode params, normalize via `normalizeKeyPart()` / `normalizeAlbumKey()` / `normalizeTrackKey()`. Match case-insensitively on normalized keys. Return `404` if zero visible scrobbles and zero `releases` match.
- **Query params**: `period=7d|30d|90d|180d|1y|all` (default `all`), `recent_limit=1..50` (default `20`).
- **Response (`200`)**:

```json
{
	"entity_type": "track",
	"artist": "Boards of Canada",
	"album": "Music Has the Right to Children",
	"track": "Roygbiv",
	"release_id": "uuid-or-null",
	"release_year": 1998,
	"duration_ms": 151000,
	"cover_url": "https://...",
	"image_url": "https://...",
	"mbids": {
		"artist_mbid": "uuid-or-null",
		"release_mbid": "uuid-or-null",
		"release_group_mbid": "uuid-or-null",
		"recording_mbid": "uuid-or-null"
	},
	"isrc": "GBBPW9800012",
	"bio": {
		"summary": "Plain text excerpt...",
		"source": "wikipedia",
		"url": "https://en.wikipedia.org/wiki/..."
	},
	"stats": {
		"total_plays": 142,
		"total_listeners": 19,
		"love_count": 7,
		"viewer_plays": 12,
		"viewer_loved": true
	},
	"tags": [{ "tag": "idm", "count": 5, "source": "community" }],
	"viewer_tags": ["late-night"],
	"top_listeners": [
		{
			"handle": "@alice@fediscrobble.app",
			"username": "alice",
			"display_name": "Alice",
			"avatar_url": null,
			"plays": 34
		}
	],
	"top_albums": [],
	"top_tracks": [],
	"recent_plays": [
		{
			"id": "scrobble-uuid",
			"listened_at": "2026-12-27T20:15:00.000Z",
			"listen_url": "https://fediscrobble.app/users/alice/listens/scrobble-uuid",
			"actor": {
				"handle": "@alice@fediscrobble.app",
				"username": "alice",
				"display_name": "Alice",
				"avatar_url": null
			}
		}
	]
}
```

_(Notes: `top_albums` populated for `artist`; `top_tracks` populated for `artist` and `album`; `love_count`/`viewer_loved` populated for `track`; `viewer_plays`/`viewer_tags` omitted or `null` when unauthenticated.)_

#### B. Single-Listen Detail & Global Paginated Listens (Web + Android)

- `GET /api/v1/listens/[id]`
  - Resolves by local `scrobbles.id` UUID. Enforces visibility (`public`/`unlisted` visible to all; `followers` visible only to owner or accepted follower via session or mobile token, else `404`).
  - Response (`200`): `{ id, track, artist, album, duration_ms, cover_url, listened_at, updated_at, source, media_player, visibility, recording_mbid, release_mbid, track_mbid, artist_mbids, isrc, origin_url, ap_activity_uri, atproto_uri, permalink_url, actor: { handle, username, display_name, avatar_url, uri }, loved_by_viewer }`.
- `GET /api/v1/listens?limit=25&max_ts=&min_ts=&actor=&q=`
  - Public global listens (`visibility = 'public'`), newest first, `limit` clamped `1..50`, exclusive `max_ts`/`min_ts` Unix seconds cursors (aligned with `getLbUserListens`).
  - Optional `actor` (local username or full handle) and `q` (max 100 chars, LIKE across artist/track/album).
  - Response (`200`): `{ items: [...], pagination: { has_older, has_newer, older_cursor, newer_cursor } }`.

#### C. Global Leaderboard Periods (Web + Android)

- `GET /api/v1/leaderboard?period=today|week|month|all_time&limit=10`
  - `period` mapping (UTC): `today` = since `00:00:00Z` today, `week` = rolling 7d, `month` = rolling 30d, `all_time` = unbounded. Defaults to `week`. `limit` clamped `1..25`.
  - Scoped strictly to `scrobbles.visibility = 'public'`.
  - Response (`200`): `{ period, from_ts, to_ts, summary: { total_listens, total_listeners }, top_listeners, top_artists, top_albums, top_tracks }`.

#### D. Search & Typeahead API (Web + Android)

- `GET /api/v1/search?q=&type=all|actors|artists|albums|tracks|tags&scope=global|me&limit=8`
  - `q`: required, trimmed, 1..100 chars (`400` if empty).
  - `scope=me`: requires session cookie or mobile token (`401` if unauthenticated); searches across the caller's own scrobbles (all visibilities) and personal tags. `scope=global`: public/unlisted entities and local/cached actors.
  - `limit`: clamped `1..25` per bucket (default `8`).
  - Response (`200`):

```json
{
	"query": "boards",
	"scope": "global",
	"actors": [
		{
			"username": "alice",
			"handle": "@alice@fediscrobble.app",
			"display_name": "Alice",
			"avatar_url": null,
			"url": "/users/alice"
		}
	],
	"artists": [{ "artist": "Boards of Canada", "plays": 84, "url": "/artist/Boards%20of%20Canada" }],
	"albums": [
		{
			"artist": "Boards of Canada",
			"album": "Geogaddi",
			"release_id": "uuid",
			"cover_url": "https://...",
			"plays": 41,
			"url": "/album/Boards%20of%20Canada/Geogaddi"
		}
	],
	"tracks": [
		{
			"artist": "Boards of Canada",
			"track": "Roygbiv",
			"album": "Music Has the Right to Children",
			"plays": 22,
			"url": "/track/Boards%20of%20Canada/Roygbiv"
		}
	],
	"tags": [{ "tag": "ambient", "count": 14, "url": "/tag/ambient" }]
}
```

_(In Wave 1, `tags` returns `[]`; Wave 2 populates it from `user_tags`.)_

#### E. HTML Routes & Fedify Routing Rules (Wave 1)

- `GET /artist/[artist]`, `GET /album/[artist]/[album]`, `GET /track/[artist]/[track]` (SSR + OG tags)
- `GET /listens` (paginated global feed + SSE `/api/v1/stream/listens` + Pause/Resume button + buffered count indicator)
- `GET /search` (full tabbed search results page backed by `/api/v1/search` logic)
- `GET /users/[identifier]/listens/[id]` + `POST` form actions (`?/editScrobble`, `?/deleteScrobble`, `?/toggleLove`)
  - **CRITICAL Fedify Hook Update (`src/hooks.server.ts:198-204`)**: Fedify serves `Listen` JSON-LD on `GET` when `Accept` requests `application/activity+json` / `application/ld+json`, and falls through to SvelteKit HTML via `onNotAcceptable()` (verified in `node_modules/@fedify/sveltekit/dist/mod.js:37-47`). For `POST`, `guardedFedifyHandle` **must** bypass Fedify for `/^\/users\/[^/]+\/listens\/[^/]+\/?$/` just as it already does for `/^\/users\/[^/]+\/?$/`.
  - In `preFedifyHandle` (`src/hooks.server.ts:144-155`), add `307` ActivityPub JSON-LD redirect for `/^\/@([^/?#]+)\/listens\/([^/?#]+)\/?$/` -> `/users/{identifier}/listens/{id}`.
- `GET /@[identifier]/listens/[id]` (re-exports load/actions from `/users/[identifier]/listens/[id]`)
- `GET /listen/[actor]/[rkey]`:
  - Resolves `actor` via `resolvePublicActor()` or ATProto DID (`did:plc:*` / `did:web:*`).
  - Resolves `rkey` first by `scrobbles.id = rkey`, else by suffix match on `scrobbles.atprotoUri` (`at://{did}/fm.teal.feed.play/{rkey}` or `fm.teal.alpha.feed.play/{rkey}`) or `scrobbles.atprotoAlphaUri`.
  - For local actors, `302` redirects to canonical `/users/{username}/listens/{scrobble.id}`; for remote/ATProto actors, renders the single-listen view directly.
- **Clickable timestamps**: Every listen row timestamp on `/`, `/listens`, `/users/[identifier]`, `/@[identifier]`, `/friends`, and entity pages links to the listen permalink with `<time datetime={iso}>`. Every artist/album/track name links to its entity page.

---

### 4.2 Wave 2 Endpoints

#### A. Personal Tags & Tag Clouds (Web + Android)

- `GET /api/tags` & `GET /api/v1/mobile/tags`
  - Query: optional `entity_type=artist|album|track&artist=&album=&track=` (returns caller's tags on that entity) OR omitted (returns caller's full tag cloud `{ tags: [{ tag, normalized_tag, count, entity_types }] }`).
- `POST /api/tags` & `POST /api/v1/mobile/tags`
  - Body: `{ entity_type: 'artist'|'album'|'track', artist: string, album?: string, track?: string, tags: string[], visibility?: 'public'|'unlisted'|'followers' }` (max 10 tags per request, each 1..48 chars, max 20 tags per actor per entity).
  - Response (`200`): `{ tags: string[] }`.
- `DELETE /api/tags` & `DELETE /api/v1/mobile/tags`
  - Body: `{ entity_type, artist, album?, track?, tag: string }` -> removes the tag (idempotent `200`).
- `GET /api/v1/actors/[handle]/tags?limit=50` (CORS `*`; optional auth for owner/follower visibility)
  - Response (`200`): `{ actor, total_tags, tags: [{ tag, normalized_tag, count, weight }] }` (`weight` normalized `0.0..1.0` for tag cloud sizing).
- `GET /api/v1/tags/[tag]?entity_type=all|artist|album|track&limit=25&offset=0` (CORS `*`; public/unlisted tags only)
  - Response (`200`): `{ tag, normalized_tag, total_count, items: [{ entity_type, artist, name, cover_url, tag_count, url }] }`.
- Web pages: `/tags` (global folksonomy cloud), `/tag/[tag]` (tagged entities), `/users/[identifier]/tags` + `/@[identifier]/tags`.

#### B. Edit Rules, Regex Cleanup, Bulk Edit & Bulk Delete (Web + Android)

- `GET /api/edit-rules` & `GET /api/v1/mobile/edit-rules`
  - Response (`200`): `{ rules: EditRuleDto[], total: number }`.
- `POST /api/edit-rules` & `POST /api/v1/mobile/edit-rules`
  - Body:
    ```json
    {
    	"kind": "regex",
    	"name": "Strip Remastered suffix",
    	"enabled": true,
    	"priority": 100,
    	"regex_pattern": "\\s*\\(\\d{4}\\s+Remaster(?:ed)?\\)$",
    	"regex_flags": "i",
    	"regex_fields": ["track", "album"],
    	"extract_mode": false,
    	"replace_track": "",
    	"replace_album": ""
    }
    ```
    Or for `kind: "exact"`: `{ kind: "exact", match_artist, match_track, match_album?, replace_artist?, replace_track?, replace_album?, enabled?, priority? }`.
  - Validation: `regex_pattern` <= 200 chars; reject nested quantifiers (`(a+)+`, `(a*)*`, `(a+)*`), backreferences (`\1`-`\9`), and lookbehind (`(?<=`, `(?<!`) via static ReDoS validator (`400` with explicit error message); max 50 regex + 200 exact rules per user (`422` if exceeded).
  - Response (`201`): `{ rule: EditRuleDto }`.
- `PATCH /api/edit-rules/[id]` & `PATCH /api/v1/mobile/edit-rules/[id]` (update fields, toggle `enabled`, reorder `priority`).
- `DELETE /api/edit-rules/[id]` & `DELETE /api/v1/mobile/edit-rules/[id]` (revoke/delete rule).
- `POST /api/edit-rules/test` & `POST /api/v1/mobile/edit-rules/test`
  - Body: `{ rule?: PartialRuleInput, use_saved_rules?: boolean, sample: { artist, track, album } }`.
  - Response (`200`): `{ matched: boolean, applied_rule_ids: string[], before: { artist, track, album }, after: { artist, track, album } }`.
- `POST /api/edit-rules/apply` (web Settings; dry-run or retroactive apply across up to 2,000 matching scrobbles per call):
  - Body: `{ rule_id?: string, dry_run?: boolean, limit?: number }`.
  - Response (`200`): `{ scanned, matched, updated, samples: [...] }`.
- `POST /api/scrobbles/bulk-edit` & `POST /api/v1/mobile/scrobbles/bulk-edit`
  - Body:
    ```json
    {
    	"match": {
    		"scrobble_ids": ["uuid1", "uuid2"],
    		"artist": "Old Artist",
    		"track": "Old Track",
    		"album": "Old Album"
    	},
    	"update": {
    		"artist": "New Artist",
    		"track": "New Track",
    		"album": "New Album",
    		"recording_mbid": "uuid-or-null",
    		"release_mbid": "uuid-or-null"
    	},
    	"remember_rule": true
    }
    ```
    (Requires either non-empty `scrobble_ids` up to 500 OR at least `match.artist`; capped at 2,000 rows per transaction; enqueues async ATProto `putRecord` for up to 50 mirrored plays per request or flags background sync.)
  - Response (`200`): `{ updated: number, rule_id: string | null }`.
- `POST /api/scrobbles/bulk-delete` & `POST /api/v1/mobile/scrobbles/bulk-delete`
  - Body: `{ scrobble_ids: string[] }` (1..200 IDs owned by caller).
  - Deletes in one `BEGIN IMMEDIATE` transaction and dispatches async AP `Delete` + ATProto `deleteRecord` (including alpha twins).
  - Response (`200`): `{ deleted: number }`.
- Extend PR #38's `PATCH /api/v1/mobile/scrobbles/[id]` (backward-compatible):
  - Optional request fields: `recording_mbid?: string | null`, `release_mbid?: string | null`, `artist_mbids?: Array<{ name: string; mbid?: string | null }>`, `isrc?: string | null`, `origin_url?: string | null`, `remember_rule?: boolean`, `apply_to_matching?: boolean`.
  - Triggers async ATProto `putRecord` + AP `Update(Listen)` sync.

#### C. MusicBrainz Linker Proxy (Web + Android)

- `GET /api/v1/musicbrainz/search?type=recording|release|release-group|artist&q=&artist=&limit=10`
  - Auth: session cookie OR `Authorization: Token/Bearer` (`401` otherwise). Shares `waitMusicBrainzRateLimit()` (1.1s serialized queue in `src/lib/server/metadata.ts:312-327`) + 5-min in-memory LRU cache (max 200 entries).
  - Response (`200`): `{ type, items: [{ mbid, title, artist, artists: [{ name, mbid }], release_name?, release_mbid?, release_group_mbid?, release_year?, duration_ms?, isrc?, cover_url?, score }] }`.
- `GET /api/v1/musicbrainz/lookup?mbid=&type=recording|release|release-group|artist&isrc=&url=`
  - Accepts any of: (a) `url` matching `https://musicbrainz.org/(recording|release|release-group|artist)/<uuid>`, (b) `mbid` + `type`, or (c) 12-char `isrc`.
  - For `recording` or `isrc`: returns recording details + `artists` with MBIDs + `releases[]` list for release picking.
  - For `release-group`: returns release group details + `releases[]` list.
  - Response (`200`): `{ type, mbid, title, artists, duration_ms?, isrc?, releases?: [{ mbid, title, date, country, track_count, cover_url }] }`.

#### D. Chart Deltas, Listening Activity, Reports, Random Picker, Friends, Obsessions & Neighbors (Web + Android)

- `GET /api/v1/actors/[handle]/charts?category=artists|albums|tracks&period=7d|30d|90d|180d|1y|all&page=1&limit=25&include_deltas=1`
  - Reuses PR #37's `getProfileChartPage()` and augments each item when `include_deltas=1` and `period !== 'all'` with:
    `{ rank, prev_rank: number | null, rank_delta: number | null, prev_plays: number, play_delta: number, is_new: boolean }`.
  - Preceding window is `[since - duration, since)` where `duration = now - since`.
- `GET /api/v1/actors/[handle]/activity?period=7d|30d|90d|180d|1y|all&tz_offset=0`
  - `tz_offset`: integer minutes east/west of UTC clamped `-840..840` (default `0`).
  - Response (`200`):
    ```json
    {
      "period": "30d",
      "total_scrobbles": 412,
      "timeline": [{ "key": "2026-12-01", "label": "Dec 1", "from": "2026-12-01", "to": "2026-12-01", "count": 14 }],
      "hour_of_day": [2, 0, 0, ...],
      "day_of_week": [58, 61, 49, 55, 64, 72, 53],
      "discovery": {
        "new_artists": 14,
        "total_artists": 48,
        "new_albums": 19,
        "total_albums": 62,
        "new_tracks": 91,
        "total_tracks": 210,
        "artist_discovery_pct": 29
      },
      "calendar_months": [{ "year": 2026, "month": 12, "count": 412 }]
    }
    ```
- `GET /api/v1/actors/[handle]/report?period=week|month|year&ref=2026-W52|2026-12|2026`
  - Powers `/users/[identifier]/reports`, `/users/[identifier]/reports/[year]`, and Android weekly/monthly/yearly digest notifications.
  - Response (`200`): `{ period, ref, from_iso, to_iso, total_scrobbles, prev_total_scrobbles, total_duration_ms, active_days, longest_streak_days, peak_hour_utc, peak_day_of_week, discovery, top_artists, top_albums, top_tracks, top_tags, timeline }`.
- `GET /api/v1/mobile/random?type=track|album|artist|loved&period=all|7d|30d|90d|180d|1y&tag=`
  - Auth: `requireMobileAuth`, `PRIVATE_NO_STORE`.
  - Picks a uniform random entity from the user's matching pool (or `404` if empty).
  - Response (`200`): `{ type, artist, track, album, release_id, cover_url, plays, last_listened_at, entity_url }`.
- `GET /api/v1/mobile/friends`
  - Auth: `requireMobileAuth`, `PRIVATE_NO_STORE`.
  - Wraps `getFriendsFeed(actor.id)` into mobile JSON: `{ listening_room: [...], following: [...], recent_plays: [...], pending_requests_count: number }`.
- `GET /api/obsession` & `GET /api/v1/mobile/obsession` (active + history)
- `PUT /api/obsession` & `PUT /api/v1/mobile/obsession` (`{ artist, track, album?, recording_mbid?, reason?, visibility? }` -> sets 7-day obsession & updates `actors.featuredItemJson`)
- `DELETE /api/obsession` & `DELETE /api/v1/mobile/obsession` (ends active obsession & clears `actors.featuredItemJson`)
- `GET /api/v1/actors/[handle]/neighbors?period=30d|all&limit=10`
  - Computes taste compatibility against active public local/federated actors (excluding self and `prefs.hideFromNeighbors === true`, bounded to top 100 active public actors in period for fast SQLite execution, cached 10 min per actor+period).
  - Response (`200`): `{ period, neighbors: [{ handle, username, display_name, avatar_url, score, label, shared_artists }], recommendations: [{ artist, sample_album, cover_url, neighbor_count, neighbor_handles }] }`.

#### E. Export & Protocol Extensions (Wave 2)

- `GET /api/export?format=listenbrainz|activitystreams|csv|jsonl`
  - `csv`: RFC 4180 `text/csv; charset=utf-8` with columns `uts,utc_time,artist,artist_mbid,album,album_mbid,track,track_mbid,recording_mbid,isrc,duration_ms,visibility,source` and spreadsheet formula-injection neutralization (prefix leading `=`, `+`, `-`, `@`, `\t`, `\r` with `'`).
  - `jsonl`: `application/x-ndjson; charset=utf-8`, one ListenBrainz listen JSON object per line.
- **Audioscrobbler `/2.0/`**:
  - Allow read-only `*.get*` methods on `GET /2.0/` (keep auth + write methods POST-only with `405` on GET).
  - Add: `track.love`, `track.unlove`, `user.getRecentTracks`, `user.getLovedTracks`, `user.getTopArtists`, `user.getTopAlbums`, `user.getTopTracks`, `user.getFriends`, `user.getPersonalTags`, `artist.getInfo`, `album.getInfo`, `track.getInfo`, `{artist,album,track}.addTags`, `{artist,album,track}.removeTag`, `{artist,album,track}.getTags`.
- **ListenBrainz `/1/*`**:
  - `POST /1/submit-listens`: persist `additional_info.artist_mbids` (string[]), `isrc`, `origin_url`, `media_player` / `music_service`; return them in `buildTrackMetadata()`.
  - `GET /1/user/[username]/followers` -> `{ user, followers: string[] }`.
  - `GET /1/stats/user/[username]/daily-activity?range=...` -> hour-of-day / day-of-week matrix in ListenBrainz format.
  - `GET /1/stats/sitewide/[metric]?range=...` (`artists` | `releases` | `recordings`).
- **`/.well-known/fediscrobble`**: advertise `entities`, `search`, `listens`, `leaderboard`, `tags`, `musicbrainz` endpoints.

---

## 5. Phased Wave Split, File Ownership & Verification Plan

> **Kanban Serialization Rule**: Because all cards operate in `workspace_kind="dir"` at `/home/jason/projects/fediscrobble`, execute **Web Wave 1** and **Web Wave 2** sequentially (Wave 2 depends on Wave 1 via `parents=[wave1_id]`). Do not run two same-repo `coder` cards concurrently in the shared `dir` workspace.

### 5.1 Web Wave 1: Entity Pages, Single-Listen Permalinks, Global `/listens`, Leaderboard Periods & Search/Typeahead

- **Prerequisite**: PR #37 merged to `master`.
- **Owned Files**:
  - **Schema (additive foundation)**:
    - `src/lib/server/db/schema.ts` (MODIFIED: add `entityMetadata` table + 3 `scrobbles_vis_*_time_idx` composite indexes)
  - **Server libs**:
    - `src/lib/server/entities.ts` (NEW: entity queries for artist/album/track, Wikimedia REST + MusicBrainz summary/bio resolver with 14d/3d SQLite cache, `assertPublicHttpUrl` guard, `getSingleListenDetail`, `getGlobalListensPage`, `getGlobalLeaderboard`, `searchAll`)
    - `src/lib/server/social.ts` (MODIFIED: parameterize `getGlobalDiscovery(period)` for `today | week | month | all_time`, include `id` & actor username for permalink links)
    - `src/lib/server/scrobble.ts` (MODIFIED: add `getActorCalendarMonths(actorId, includeFollowersOnly)` for month/year library quick-jump)
    - `src/hooks.server.ts` (MODIFIED: `guardedFedifyHandle` POST bypass for `/users/[^/]+/listens/[^/]+/?$` + `preFedifyHandle` 307 AP redirect for `/@[^/]+/listens/[^/]+`)
  - **API routes**:
    - `src/routes/api/v1/entities/artist/[artist]/+server.ts` (NEW)
    - `src/routes/api/v1/entities/album/[artist]/[album]/+server.ts` (NEW)
    - `src/routes/api/v1/entities/track/[artist]/[track]/+server.ts` (NEW)
    - `src/routes/api/v1/listens/+server.ts` (NEW)
    - `src/routes/api/v1/listens/[id]/+server.ts` (NEW)
    - `src/routes/api/v1/leaderboard/+server.ts` (NEW)
    - `src/routes/api/v1/search/+server.ts` (NEW)
    - `src/routes/.well-known/fediscrobble/+server.ts` (MODIFIED: add new public discovery paths)
  - **Web pages & components**:
    - `src/routes/artist/[artist]/+page.{server.ts,svelte}` (NEW)
    - `src/routes/album/[artist]/[album]/+page.{server.ts,svelte}` (NEW)
    - `src/routes/track/[artist]/[track]/+page.{server.ts,svelte}` (NEW)
    - `src/routes/users/[identifier]/listens/[id]/+page.{server.ts,svelte}` (NEW)
    - `src/routes/@[identifier]/listens/[id]/+page.{server.ts,svelte}` (NEW)
    - `src/routes/listen/[actor]/[rkey]/+page.server.ts` + `+page.svelte` (NEW)
    - `src/routes/listens/+page.{server.ts,svelte}` (NEW)
    - `src/routes/search/+page.{server.ts,svelte}` (NEW)
    - `src/lib/components/SearchTypeahead.svelte` (NEW: accessible ARIA combobox with keyboard nav & debounced `/api/v1/search`)
    - `src/routes/+layout.svelte` (MODIFIED: add `/listens` nav link + `<SearchTypeahead />` in header)
    - `src/routes/+page.{server.ts,svelte}` (MODIFIED: leaderboard period switcher `today|week|month|all_time`, "View all listens" link to `/listens`, clickable timestamps & entity links)
    - `src/routes/users/[identifier]/+page.{server.ts,svelte}` (MODIFIED: clickable timestamps to listen permalinks, entity links on rows/charts, month/year quick-jump calendar selector)
    - `src/routes/friends/+page.svelte` (MODIFIED: clickable timestamps & entity links)
    - `src/routes/compare/+page.svelte` (MODIFIED: wire handle autocomplete via `/api/v1/search?type=actors`)
  - **Tests**:
    - `src/lib/server/entities.test.ts` (NEW)
    - `src/routes/users/[identifier]/listens/[id]/listen-permalink.test.ts` (NEW)

- **Wave 1 Acceptance Criteria**:
  1. `/artist/[artist]`, `/album/[artist]/[album]`, and `/track/[artist]/[track]` render stats, top listeners, top albums/tracks, cached Wikimedia/MB bio (when available, graceful omission when offline/disabled), artwork, and recent plays with clickable permalinks; case-insensitive normalized-key lookup works across Unicode.
  2. `/users/[identifier]/listens/[id]` returns HTML for browsers, ActivityPub `Listen` JSON-LD for `Accept: application/activity+json`, and accepts owner `POST` form actions (`editScrobble`, `deleteScrobble`, `toggleLove`) without Fedify 405 errors; `/listen/[actor]/[rkey]` resolves both UUIDs and ATProto `rkey`s.
  3. `/listens` paginates public plays with `Older`/`Newer` cursors, actor/search filter, live SSE prepending, and a `Pause live` toggle that buffers incoming count until resumed.
  4. `/` leaderboard switches cleanly between `today`, `week`, `month`, and `all_time` via URL query `?period=` and matches `/api/v1/leaderboard`.
  5. Header typeahead (`<SearchTypeahead />`) and `/search` return actors, artists, albums, and tracks with full keyboard navigation (`ArrowDown`/`ArrowUp`/`Enter`/`Escape`); profile exposes month/year quick-jump buttons.

- **Wave 1 Required `REDCHECK`s**:
  - `followers`-only scrobbles never appear on `/artist/*`, `/album/*`, `/track/*`, `/listens`, `/api/v1/leaderboard`, `/api/v1/search?scope=global`, or `/api/v1/listens/[id]` for unauthenticated/non-follower callers.
  - External bio/image fetches are gated by `FEDISCROBBLE_DISABLE_ARTWORK_FETCH !== '1'`, use `safePublicFetch()` / `normalizeArtworkUrl()`, strip all HTML tags from wiki summaries, and never block SSR beyond a 2.5s timeout.
  - Fedify AP content negotiation on `/users/[identifier]/listens/[id]` and `/@[identifier]/listens/[id]` (307) still passes all existing federation tests.
  - `SearchTypeahead` meets WCAG 2.2 combobox/listbox semantics (`role="combobox"`, `aria-expanded`, `aria-activedescendant`, focus restoration).

---

### 5.2 Web Wave 2: Personal Tags, Edit Rules & Bulk Hygiene, MusicBrainz Linker & ATProto Sync, Listening Reports & Social Parity

- **Prerequisites**: Web Wave 1 and PR #38 merged to `master`.
- **Owned Files**:
  - **Schema (additive foundation)**:
    - `src/lib/server/db/schema.ts` (MODIFIED: add 7 nullable columns + 2 indexes on `scrobbles`; add `userTags`, `editRules`, `obsessions` tables)
  - **Server libs**:
    - `src/lib/server/tags.ts` (NEW: tag normalization, add/remove, actor tag clouds, global folksonomy, entity tags)
    - `src/lib/server/edit-rules.ts` (NEW: static ReDoS validator, rule CRUD, deterministic rule pipeline for `exact` + `regex` + `extractMode`, dry-run test, retroactive apply, bulk edit/delete)
    - `src/lib/server/musicbrainz.ts` (NEW: rate-limited MB search/lookup/ISRC/URL parser + 5-min LRU cache sharing `waitMusicBrainzRateLimit()` from `metadata.ts`)
    - `src/lib/server/reports.ts` (NEW: period-over-period chart rank deltas, hour-of-day/day-of-week scrobble clock, period discovery stats, weekly/monthly/yearly reports, random picker, obsessions, neighbors + multi-neighbor recommendations)
    - `src/lib/server/scrobble.ts` (MODIFIED: store new MBID/ISRC/originUrl/mediaPlayer/atprotoAlphaUri columns; run `applyEditRules()` on ingest; extend `updateScrobbleMetadata()` with optional MBID/ISRC/originUrl and async `editSyncHook` for ATProto `putRecord` + AP `Update(Listen)`)
    - `src/lib/server/atproto.ts` (MODIFIED: full `fm.teal.feed.play` fields, `updateAtProtoPlayRecord()` with `putRecord` across both stable + alpha twins, twin delete in `deleteAtProtoPlayRecord()`, inbound twin tracking into `atprotoAlphaUri`)
    - `src/lib/server/federation.ts` (MODIFIED: add `emitUpdateForScrobble()`, include `artistMbId` URLs in `buildListenActivity()`)
    - `src/lib/server/portability.ts` (MODIFIED: add `exportCsvArchive()` with formula-injection neutralization and `exportJsonlArchive()`)
    - `src/lib/server/audioscrobbler.ts` & `src/routes/2.0/+server.ts` (MODIFIED: allow read-only `*.get*` on GET; add love/unlove, recent/loved/top/friends/tags/info methods)
    - `src/lib/server/listenbrainz.ts` & `src/routes/1/**` (MODIFIED: ingest/return `artist_mbids`, `isrc`, `origin_url`, `media_player`; add `user/[username]/followers`, `stats/user/[username]/daily-activity`, `stats/sitewide/[metric]`)
    - `src/lib/server/entities.ts` (MODIFIED: wire community/viewer tags into entity info & search)
    - `src/lib/server/scheduler.ts` (MODIFIED: add `hideFromNeighbors` and `applyEditRulesOnImport` to `AccountPrefs`)
  - **API routes**:
    - `src/routes/api/tags/+server.ts` (NEW) & `src/routes/api/v1/mobile/tags/+server.ts` (NEW)
    - `src/routes/api/v1/actors/[handle]/tags/+server.ts` (NEW) & `src/routes/api/v1/tags/[tag]/+server.ts` (NEW)
    - `src/routes/api/edit-rules/+server.ts` (NEW), `[id]/+server.ts` (NEW), `test/+server.ts` (NEW), `apply/+server.ts` (NEW)
    - `src/routes/api/v1/mobile/edit-rules/+server.ts` (NEW), `[id]/+server.ts` (NEW), `test/+server.ts` (NEW)
    - `src/routes/api/scrobbles/bulk-edit/+server.ts` (NEW), `bulk-delete/+server.ts` (NEW)
    - `src/routes/api/v1/mobile/scrobbles/bulk-edit/+server.ts` (NEW), `bulk-delete/+server.ts` (NEW)
    - `src/routes/api/v1/mobile/scrobbles/[id]/+server.ts` (MODIFIED from PR #38: accept optional MBID/ISRC/remember_rule/apply_to_matching)
    - `src/routes/api/v1/musicbrainz/search/+server.ts` (NEW), `lookup/+server.ts` (NEW)
    - `src/routes/api/v1/actors/[handle]/charts/+server.ts` (NEW), `activity/+server.ts` (NEW), `report/+server.ts` (NEW), `neighbors/+server.ts` (NEW)
    - `src/routes/api/v1/mobile/random/+server.ts` (NEW), `friends/+server.ts` (NEW), `obsession/+server.ts` (NEW)
    - `src/routes/api/obsession/+server.ts` (NEW)
    - `src/routes/api/export/+server.ts` (MODIFIED: add `csv` & `jsonl`)
    - `src/routes/1/user/[username]/followers/+server.ts` (NEW), `src/routes/1/stats/sitewide/[metric]/+server.ts` (NEW)
    - `src/routes/.well-known/fediscrobble/+server.ts` (MODIFIED)
  - **Web pages & components**:
    - `src/routes/tags/+page.{server.ts,svelte}` (NEW), `src/routes/tag/[tag]/+page.{server.ts,svelte}` (NEW)
    - `src/routes/users/[identifier]/tags/+page.{server.ts,svelte}` (NEW) & `src/routes/@[identifier]/tags/+page.{server.ts,svelte}` (NEW)
    - `src/routes/users/[identifier]/reports/+page.{server.ts,svelte}` (NEW) & `src/routes/users/[identifier]/reports/[year]/+page.{server.ts,svelte}` (NEW)
    - `src/lib/components/TagEditor.svelte` (NEW), `src/lib/components/MusicBrainzLinker.svelte` (NEW), `src/lib/components/ScrobbleClock.svelte` (NEW)
    - `src/lib/components/TopChartDrawer.svelte` (MODIFIED: render rank delta badges `↑N` / `↓N` / `NEW`)
    - `src/routes/artist/[artist]/+page.svelte`, `album/[artist]/[album]/+page.svelte`, `track/[artist]/[track]/+page.svelte` (MODIFIED: embed `<TagEditor />` and tag pills)
    - `src/routes/users/[identifier]/listens/[id]/+page.svelte` & `users/[identifier]/+page.svelte` (MODIFIED: MusicBrainz linker in edit panel, bulk-select toolbar for bulk edit/delete, "Remember edit rule" + "Apply to all matching" checkboxes, 1-click "Set as obsession", link to Reports & Tags, rank delta badges on top charts)
    - `src/routes/settings/+page.{server.ts,svelte}` & `src/lib/settings-tabs.ts` (MODIFIED: add `Rules & hygiene` tab with edit/regex rule manager + dry-run tester + CSV/JSONL export buttons + `hideFromNeighbors` opt-out toggle in Privacy tab)
    - `src/routes/compare/+page.{server.ts,svelte}` (MODIFIED: add Neighbors & multi-neighbor recommendations panel for signed-in users)
  - **Tests**:
    - `src/lib/server/tags.test.ts` (NEW)
    - `src/lib/server/edit-rules.test.ts` (NEW: includes ReDoS rejection & capture-group extraction tests)
    - `src/lib/server/musicbrainz.test.ts` (NEW)
    - `src/lib/server/reports.test.ts` (NEW: rank deltas, scrobble clock, discovery, random picker, obsessions, neighbors)
    - Updates to `src/lib/server/atproto.test.ts`, `src/lib/server/audioscrobbler.test.ts`, `src/lib/server/listenbrainz.test.ts`, `src/lib/server/portability.test.ts`, `src/lib/server/mobile.test.ts`

- **Wave 2 Acceptance Criteria**:
  1. Users can add/remove personal tags on any artist, album, or track from web and mobile API; public/unlisted tags populate `/tags`, `/tag/[tag]`, and entity tag clouds; `followers`-only tags remain strictly private.
  2. Users can create, toggle, test, delete, and retroactively apply exact and regex edit rules; newly submitted scrobbles auto-rewrite cleanly before deduplication; bulk edit & bulk delete update/remove selected plays atomically; CSV (formula-safe) & JSONL exports download cleanly.
  3. Listen editor supports searching MusicBrainz, pasting MBIDs or `musicbrainz.org` URLs, looking up ISRCs, picking a release, and saving `recordingMbid`/`releaseMbid`/`artistMbids`/`isrc`; editing or deleting an ATProto-mirrored play syncs `putRecord`/`deleteRecord` to both `fm.teal.feed.play` and `fm.teal.alpha.feed.play` twins when present, and emits AP `Update(Listen)`/`Delete`.
  4. Profile charts show period-over-period rank deltas; `/users/[identifier]/reports` and `/reports/[year]` render scrobble clock (hour-of-day + day-of-week), discovery stats, and top entities; obsessions, neighbors (with opt-out), random picker, mobile friends, and `/2.0/` + `/1/` extensions all pass integration tests.

- **Wave 2 Required `REDCHECK`s**:
  - **ReDoS defense**: Verify malicious patterns (`(a+)+$`, `([a-zA-Z]+)*$`, `(?<=foo)bar`, `(a)\1`, >200 chars) are rejected with `400` before `new RegExp()` is ever called.
  - **CSV formula injection**: Verify artist/track/album starting with `=`, `+`, `-`, `@` are neutralized in CSV export.
  - **Privacy & opt-out**: Verify `followers`-only plays/tags/obsessions never leak to public endpoints; verify `hideFromNeighbors: true` excludes the user from all `/neighbors` responses; verify every enabled feature (edit rule, obsession, tag, neighbor visibility, ATProto outbound sync) has an in-app disable/revoke control.
  - **Mobile cache headers**: Verify every `/api/v1/mobile/*` response (2xx and 4xx) returns `Cache-Control: private, no-store`.
  - **ATProto error resilience**: Verify PDS `putRecord`/`deleteRecord` failures never roll back local edits/deletes and record the error cleanly on `mirrors.lastError`.

---

## 6. Exact Verification Commands & Host Constraints

- **Host**: Aurora Linux (Fedora Immutable, 31 GB RAM). Never run `dnf`. Never mutate live `./data/fediscrobble.db` or restart `fediscrobble.service` during implementation/testing.
- **Test DB isolation**: Vitest runs automatically against isolated `./data/test.db` via `src/test/global-setup.ts` (`pnpm drizzle-kit push --force` with `DATABASE_URL=./data/test.db`, `FEDISCROBBLE_DISABLE_ARTWORK_FETCH=1`, `FEDISCROBBLE_DISABLE_FEDERATION=1`).
- **Required gate before every commit (Wave 1 & Wave 2)**:
  ```bash
  cd /home/jason/projects/fediscrobble
  pnpm format
  pnpm check
  pnpm lint
  pnpm test
  DATABASE_URL=./data/test.db pnpm build
  ```
- **Deploy (only after explicit release approval)**:
  Push to `master` and restart `systemctl --user restart fediscrobble.service` (`ExecStartPre` runs `pnpm db:push --force`).
