# FediScrobble Web + Android Parity Direction

**Reading the brief:** Turn a growing feature list into one listening club where music stays primary, listening history reads like a record ledger, and power-user correction tools stay out of the way until needed.

## Directions

### 1. Sleeve Notes After Dark - grounded recommendation

**How it works:** Entity pages use the structure of an album sleeve: artwork and title first, concise liner-note biography second, plays and listeners as catalogue annotations. Listen rows resemble a tracklist. Reports become the folded insert inside the sleeve. Editing, regex rules, exports, and automation live in a separate workbench with plain language and ordinary form controls. The existing vinyl fallback, mint action color, coral presence color, and Inter numerals carry across Web, Android, notifications, and widgets.

**Precedent:** Reid Miles's Blue Note sleeves, with the information hierarchy of a 33 1/3 book rather than a streaming-service homepage.

**Risk:** Literal paper textures, faux print marks, or excessive music nostalgia would make the interface kitsch. Use the editorial hierarchy only. Keep the canvas digital and the controls conventional.

**Buildable first step:** Create the shared entity hero, listen row, rank delta, and state-banner contracts from the existing `AlbumArt`, `fs-panel`, `fs-link`, `VinylSleeveArt`, and `FediColors` patterns.

### 2. Broadcast Desk

**How it works:** Treat the app as a small radio console. A persistent status strip shows live, paused, queued, or offline state. Charts resemble signal meters, the scrobble clock resembles a tuned dial, and the ongoing notification becomes the smallest transport display. Every visual meter has an adjacent numeric value and a static alternative.

**Precedent:** NTS Radio's programme guide crossed with the restrained indicators on a Braun T3 radio.

**Risk:** A console metaphor invites decorative knobs, fake VU meters, and tiny labels. Those would compete with the actual listening data and make a simple feed feel like pro audio software.

### 3. The Pressing Archive

**How it works:** Make metadata the organizing principle. Every entity receives a catalogue record with MBIDs, release relationships, listener counts, and revision state. Reports use tabular ledgers, and the MusicBrainz linker becomes the central workflow rather than an optional disclosure.

**Precedent:** Discogs release pages and a library card catalogue.

**Risk:** This privileges collectors over listeners. It would expose identifiers before people need them and make the product feel like database administration.

## The safe one I'm refusing

A dark SaaS dashboard with a four-card KPI row, interchangeable chart cards, a growing pill toolbar, and a sixth bottom-nav destination called More. That treatment could be reskinned for a fitness app by changing the noun. A direct Last.fm clone is equally flat. FediScrobble already has a useful visual idea: a nocturnal sleeve, a live club, and a small record ledger. The parity work should deepen that idea.

## Pick

**Sleeve Notes After Dark**, because it gives the new surfaces a recognizable reading rhythm without turning editing and accessibility into a theme-park exercise. The listening surfaces stay editorial. The workbench stays direct.

Method: Twyla Tharp's spine from _The Creative Habit_. The spine for every implementation decision is: **art is the cover, history is the ledger, corrections happen at the workbench.**

---

## 1. Source baseline and current diagnosis

Binding product contracts:

- `/home/jason/projects/fediscrobble/docs/specs/PARITY-WEB-SPEC.md`
- `/home/jason/projects/fediscrobble-android/docs/specs/PARITY-ANDROID-SPEC.md`

Read current visual and interaction baselines:

- Web `src/routes/layout.css`, `src/routes/+layout.svelte`, `src/routes/+page.svelte`, `AlbumArt.svelte`, `ListeningActivityChart.svelte`, and `TopChartDrawer.svelte`
- Android `ui/theme/Theme.kt`, `MainActivity.kt`, all four current screen files, `VinylSleeveArt.kt`, and `EqualizerBars.kt`
- Repository `README.md` and the OpenKnowledge FediScrobble plan

The Web currently says: a live vinyl club with restrained editorial type, mint links, warm presence, and tactile sleeves.

Android currently says: a focused two-tab scrobbling utility with a strong now-playing hero and a long settings page.

The gap: parity can turn the first into an analytics dashboard and the second into a settings maze. The shared model below prevents both failures.

### Non-negotiable product rules

1. Music metadata leads. Charts and account controls never displace the current or selected music.
2. Use sections and divided rows for repeated data. Reserve cards for a hero, a dialog, or a genuinely independent tool.
3. One warm hero per screen. Everything below it uses the normal surface hierarchy.
4. Advanced metadata and automation use progressive disclosure. Consequence, privacy, and recovery information remains visible before commit.
5. Every status has words. Every chart has values or an equivalent data view. Every destructive action has a specific recovery or confirmation path.
6. Web and Android share vocabulary and semantics, while navigation and controls remain native to each platform.

---

## 2. Shared visual and content grammar

### Color roles

| Role   | Meaning                                                                         | Required non-color cue                                                          |
| ------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Mint   | Primary action, links, selected state, loved, synchronized, primary data series | Underline, selected indicator, heart shape, check icon, label, or numeric value |
| Coral  | Now playing, presence, secondary data series, privacy notice                    | Live text, equalizer icon, visibility label, or series label                    |
| Gold   | New chart entry, milestone, paused state, attention that is not an error        | `NEW`, pause icon, milestone text, or warning label                             |
| Danger | Failed operation and destructive action                                         | Error text, warning icon, destructive verb, confirmation                        |

No status may depend on these roles alone. Disabled text is the only text that may use a reduced-opacity treatment. Essential secondary copy uses the explicit muted token rather than alpha-dimming the ink token.

### Type and spacing

- Keep Inter on both platforms. Use `tnum` or `fs-tabular` for plays, ranks, durations, dates, percentages, and chart axes.
- Web uses the existing `fs-display`, `fs-h2`, `fs-body`, `fs-meta`, and `fs-label` scale. Long entity names wrap; they do not shrink to fit.
- Android uses the existing 28/20/16/15/14/13sp hierarchy. Remove fixed text colors from typography definitions so each theme supplies the correct `on*` role.
- Use a 4px base grid. Standard Web section gaps are 24px and 40px. Android screen padding is 16dp, section gaps 24dp, and related-item gaps 8dp or 12dp.
- Body copy stays near 60-68 characters per line on desktop. Biography and rule help text never span the full 1440px viewport.

### Shared component contracts

| Component            | Contract                                                                                                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sleeve artwork       | Square cover, subtle sleeve border, deterministic vinyl fallback. Decorative beside duplicate track text; informative alt only when the image itself is the link or adds identification. No animation on widgets or under reduced motion. |
| Listen row           | Artwork, track link, artist link, optional album link, actor where relevant, local relative time with exact accessible timestamp, visibility text, love state, and overflow actions. Timestamp opens the permanent listen URL.            |
| Entity hero          | Entity type eyebrow, artwork, wrapping title, linked parents, concise `dl` stats, community tags, personal tags, biography with source attribution. No row of detached KPI cards.                                                         |
| Period control       | Native select on narrow screens, labeled segmented buttons when all options fit. URL or saved-state persistence. Human labels such as `7 days`, `30 days`, `This year`, `All time`.                                                       |
| Rank delta           | Arrow plus number or `NEW`, with accessible previous/current rank and period comparison. Play delta appears separately as signed plays.                                                                                                   |
| State banner         | Specific state, preserved-data explanation where relevant, and one recovery action. Error text never appears only in a toast that disappears.                                                                                             |
| Empty state          | Explain why the surface is empty and provide the next real action. No decorative illustration without a useful next step.                                                                                                                 |
| Workbench disclosure | Closed by default for MusicBrainz IDs, regex syntax, federation details, retroactive application, proxy credentials, and automation secrets. Summary remains visible when closed.                                                         |

---

## 3. Web navigation and responsive frame

### Primary IA

| Location           | Signed-in destinations and actions                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Primary navigation | `Club` `/`, `Listens` `/listens`, `Listening room` `/friends`, `Taste match` `/compare`                                                                                                                 |
| Top-level action   | `Search` opens the typeahead. Use a visible search icon plus accessible text; at wide widths it may render as a 240px input.                                                                            |
| Avatar disclosure  | `Your profile`, `Settings`, `Sign out`. Use ordinary links inside a disclosure, `aria-expanded`, Escape close, outside-pointer close, and focus return. Do not use ARIA menu roles for site navigation. |
| Footer             | `Developers`, `Node discovery`, `Android app`, `GitHub`, plus the existing short product description.                                                                                                   |
| Signed out         | Replace the avatar disclosure with `Sign in`. Keep public Club, Listens, Taste match, Search, and Developers available.                                                                                 |

This removes two crowded header links before `/listens` and Search arrive. Settings remains one tap away and keeps its current URL.

### Typeahead behavior

- Use one named combobox with `aria-expanded`, `aria-controls`, `aria-activedescendant`, and a listbox popup. DOM focus stays in the input.
- Arrow keys move the active option, Home/End move to the edges, Enter opens it, Escape closes and restores the input, and Tab closes without trapping the user.
- Group results under `Listeners`, `Artists`, `Albums`, `Tracks`, and, in Wave 2, `Tags`. Show result type in text, not only an icon.
- Debounce at 250ms, ignore stale responses, preserve the typed query on network failure, and offer `View all results for “query”` as the final option.
- At 390px, Search opens a full-width modal dialog below the sticky header. Initial content includes recent searches and a `My library` / `Global` scope control. The full `/search` route remains deep-linkable.

### Layout frame

- At 1440px, content uses the existing `max-w-6xl` container, approximately 1152px. Use a 12-column grid: 8 columns for primary content and 4 for listeners, metadata, or related entities.
- At 390px, use one column with 16px page gutters. The header keeps logo, Search, and avatar on the first row; the four primary links share a second row. If translated labels overflow, use the existing faded horizontal scroll with all links keyboard reachable.
- At 320px and 200% text, controls wrap and entity titles expand. No page-level horizontal scrolling, clipped tooltip, or fixed-height text container.
- Sticky chrome uses the existing header offset. Drawers and bottom action bars must not cover the focused control or the final list row.

---

## 4. Web surface specifications

### 4.1 Artist, album, and track entity pages

Routes: `/artist/[artist]`, `/album/[artist]/[album]`, `/track/[artist]/[track]`.

#### Shared hero order

1. Breadcrumb or back link: `Search` or the originating profile/chart, preserving filter state on return.
2. Entity eyebrow: `ARTIST`, `ALBUM`, or `TRACK`.
3. Artwork: 184px desktop, 96px mobile, with the existing vinyl fallback.
4. Wrapping H1 and linked parent names. Album links artist; track links artist and album.
5. Release year, duration, or other available identifiers in one muted metadata line.
6. Inline `dl` statistics: total plays, total listeners, viewer plays when authenticated, and love count for tracks. Values lead; labels remain adjacent.
7. Community tag pills and a separate `Your tags` group in Wave 2.
8. Optional biography capped at four lines with `Read more` disclosure and a resting-underlined source link.
9. Only a meaningful primary action: `Love track` / `Loved` on tracks and `Set as obsession` in Wave 2. Artist and album heroes do not need a filler CTA.

#### Content below the hero

| Entity | Primary column                                                     | Secondary column                                                                                   |
| ------ | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Artist | `Top albums` sleeve grid, `Top tracks` ranked list, `Recent plays` | `Top listeners`, available external links, related tags                                            |
| Album  | `Top tracks` as the tracklist, `Recent plays`                      | `Top listeners`, release details, other albums by the artist if available in the existing response |
| Track  | `Recent plays`, listening activity when period data is available   | `Top listeners`, `Appears on` album details, loved state, recording identifiers                    |

At 390px, secondary content follows primary content in DOM order. Album grids use two columns. Listen rows put the timestamp below track and artist text when horizontal space is insufficient.

#### Entity states

- Missing artwork: deterministic vinyl sleeve with the same dimensions.
- Missing or timed-out biography: omit the biography block. Do not replace actual plays with an external-service error.
- No community tags: omit that group; an empty `Your tags` group still offers `Add tags` to the signed-in viewer.
- No visible scrobbles or matching release: return the specified 404. Do not render a zero-stat page for an entity that may be private.
- Slow initial load: reserve hero artwork and stat geometry with a skeleton; do not show fake zero counts.
- Long Unicode names and mixed scripts: wrap by default, preserve normalized lookup, and never apply uppercase transforms to the display name.

### 4.2 Permanent single-listen page

Routes: canonical `/users/[identifier]/listens/[id]`, alias `/@[identifier]/listens/[id]`, and resolver `/listen/[actor]/[rkey]`.

Treat the page as the catalogue card for one play.

- Use a centered 760px reading measure within the normal container. A 144px sleeve anchors the track, artist, album, listener avatar, and exact played time.
- Display local date and time in visible text, with ISO datetime in `<time datetime>` and the full UTC value available in the accessible description or title.
- Show `Public`, `Unlisted`, or `Followers only` in words. Show source and media player when present.
- Provide `Copy listen link` and `Share spin`. Owner-only actions are `Love/Unlove`, `Edit listen`, and `Delete listen`.
- Keep `Recording & release IDs`, `ISRC`, `Origin`, and `ActivityPub / ATProto links` inside a closed `Metadata & federation` disclosure. Explain the protocol line in plain English next to it.
- Delete uses the shared confirmation dialog: name the track, state that the play is removed from history and synchronized copies, preserve the draft/context on failure, and never promise an undo the backend does not provide.
- Unauthorized or private listens use the same 404 treatment as a missing ID so the page does not confirm private content exists.
- Every timestamp on Club, Listens, profiles, Friends, entity pages, and search results uses this same permalink contract.

### 4.3 Global `/listens` firehose

#### Header and controls

- H1: `Listens`.
- Dek: `Public plays from this node and its subscribed music relays.`
- Filters: one labeled actor field, one labeled search field, and `Apply filters`. Active filters appear in the URL and as removable text chips.
- Live control: a 44px minimum button with icon and visible text `Pause live` or `Resume live`. Adjacent status text is `Live`, `Paused`, `Reconnecting`, or `Offline`; a dot is decorative only.

#### Streaming behavior

1. While live, prepend new unique rows without animating the whole list.
2. Pause freezes the rendered rows and buffers incoming plays. Show `N new plays waiting` beside `Resume live`.
3. Resume inserts the buffer once and announces `N new plays added` through the existing polite announcer. Preserve the user's reading anchor; do not force a scroll to top.
4. The feed list itself is not an assertive live region. Announce connection changes and resume summaries only. Do not announce every incoming track.
5. `Older` and `Newer` remain explicit pagination controls. Changing filters clears stale buffered events and returns to the newest matching page.
6. SSE failure leaves loaded rows readable with `Live updates are reconnecting. Loaded listens are still available.` Provide `Retry live connection` only when automatic reconnect has failed.

Empty copy: `No public listens match these filters. Clear filters or try a different artist, track, album, or listener.` A node with no data at all instead offers `Connect a player` for the signed-in viewer and the relay guidance allowed by role.

### 4.4 Reports, scrobble clock, heatmaps, and rank changes

Routes: `/users/[identifier]/reports` and `/users/[identifier]/reports/[year]`, with profile chart deltas reused in `TopChartDrawer`.

#### Report composition

- Period tabs: `Week`, `Month`, `Year`; year reports also expose a year list. Keep the selected report reference in the URL.
- Lead with one editorial summary: total spins, listening duration, active days, and previous-period comparison in a single `dl` row.
- Follow with `Top of the stack` charts, `Listening rhythm`, `New discoveries`, and `Tag notes`. Use section dividers rather than a grid of identical stat cards.
- A single sentence names the peak day/hour and the largest discovery change. It must be derived from returned data, never generated as vague praise.

#### Scrobble clock and heatmaps

- Desktop clock: a static 24-hour radial chart with direct labels for peak hours and midnight/noon axis marks. Mobile and Android use a 24-row horizontal hour chart. Both are secondary representations of the same values.
- Every clock has an adjacent `Hourly listening` data list or table with hour, count, and percentage. The SVG/Canvas can be `aria-hidden` when that equivalent is present.
- Calendar heatmaps use native links/buttons for days with accessible names such as `Tuesday, December 1: 14 spins. Filter history to this day.` Selected days use a border and text detail, not a darker fill alone.
- Empty heatmap cells have a visible outline and accessible `0 spins`. Provide a chronological data list as a disclosure. Keyboard navigation uses ordinary Tab order; no custom grid is required. On coarse pointers, use 44px day rows from that list as the interaction surface rather than shrinking calendar hit areas.
- Tooltips appear on hover and focus, remain inside the viewport, and are never the sole location of a value.

#### Rank-change contract

| Data                      | Visible                                          | Accessible name/example                                          |
| ------------------------- | ------------------------------------------------ | ---------------------------------------------------------------- |
| Improved from rank 8 to 5 | `↑ 3`                                            | `Up 3 places, from 8 to 5, compared with the previous 7 days.`   |
| Declined from rank 3 to 6 | `↓ 3`                                            | `Down 3 places, from 3 to 6, compared with the previous 7 days.` |
| Unchanged                 | `0` plus visually hidden or adjacent `No change` | `No rank change from the previous period.`                       |
| Newly ranked              | `NEW`                                            | `New in this chart. Not ranked in the previous period.`          |
| Previous rank unavailable | `N/A` plus `No prior rank`                       | `No previous-period rank available.`                             |

Play change uses explicit `+12 plays`, `-4 plays`, or `No play-count change`. Do not reuse the rank arrow for play count. Mint/coral/gold styling is secondary to these labels.

### 4.5 Listen editor and MusicBrainz linker

Use the existing inline edit context on profile/listen pages. Preserve the originating scroll position and all draft values.

#### Progressive order

1. **Track details:** Artist, Track, Album, with required-field and length guidance before submission. `Save changes` handles a simple text correction without opening any advanced UI.
2. **Match to MusicBrainz (optional):** A disclosure explaining `Add a recording, release, and credited-artist match so this play links cleanly across services.`
3. **Apply more broadly (optional):** Separate checkboxes for `Remember this correction for future matching plays` and `Also update existing matching plays`. Each has a plain consequence statement. Neither is selected by default.

#### MusicBrainz flow

- Default search type is `Recording`; query is prefilled from artist and track. `Search` is explicit so rate limiting is understandable.
- Results are a labeled radio list with title, credited artists, release, year, duration, and score when available. Each row has a 44px minimum target.
- A separate `Paste a MusicBrainz URL, MBID, or ISRC` field has `Look up` and a format example. Invalid input stays in place beside a specific error.
- Selecting a recording fills a review summary. When multiple releases exist, show `Choose a release`; never silently pick the first pressing.
- Credited artists appear in the review summary with their identifiers. The save action is `Use this match`, followed by the normal `Save changes` commit boundary.
- Network failure copy: `MusicBrainz could not be reached. Your edits are still here. Retry the lookup or save without external IDs.`
- Duplicate submission is disabled only while the relevant lookup/save is pending. The rest of the draft remains editable.

### 4.6 Bulk edit and bulk delete

- Selection checkboxes appear on owner listen rows. The first selection reveals a toolbar directly above the list: `N selected`, `Edit metadata`, `Delete`, and `Clear selection`.
- The toolbar is not fixed over content on mobile. At desktop it may stick below the header only if hit-testing proves it does not obscure focused rows.
- Bulk edit opens a review panel with the match scope, before/after sample, changed fields, and the batch cap. Distinguish `37 selected plays` from `Matching plays by this artist, up to 2,000 per batch`.
- `Remember as an exact rule` and `Apply to existing matches` remain independent choices. Saving a rule alone never triggers retroactive edits.
- Completion states: `Updated 37 plays. Federation sync continues in the background.` Partial mirror failure does not roll back the local result and links to the relevant sync status.
- Bulk delete names the exact selected count and includes several track examples. Confirm label: `Delete 37 plays`. Failure preserves selection and identifies what did not complete.

### 4.7 Exact and regex rule manager

Location: Web Settings, new `Rules & hygiene` tab. Android uses the same mental model inside `Rules & blocklist`.

#### Default view

- Intro: `Corrections fix future plays as they arrive. Test cleanup rules on a sample before applying them to your history.`
- Section 1: `Remembered corrections` for exact matches.
- Section 2: `Cleanup rules` for regex replacement and extraction.
- Each row shows enabled state, plain-language summary, priority, match count, last matched date, and overflow actions. Provide `Move up` / `Move down`; dragging is optional and never the only ordering method.
- Disabled rules stay readable and say `Off`. Deletion uses a confirmation naming the rule and confirms that existing corrected plays are unchanged.

#### Builder

1. Start with presets: `Strip Remastered/Deluxe`, `Extract first artist`, and `Split Artist - Track`. Choosing a preset opens an editable rule, never an immediate save.
2. Choose `Find and replace` or `Extract details` before exposing syntax.
3. Show target fields as checkboxes: Track, Artist, Album, and Album artist after the plan amendment in §12.
4. Extraction exposes source field and named-group fields with one worked example. `Artist - Track` uses a literal example in visible copy.
5. Keep `Pattern`, `Replacement`, `Flags`, `Priority`, and `Stop after this rule` in a `Technical settings` disclosure for users who need them.
6. The sample tester is always visible beside or below the builder. It shows before, after, matched rule names, and final values. `Test sample` performs no save.
7. Saving applies to future plays only. `Apply to existing plays` is a separate action after a successful dry run.

Plain validation examples:

- `This pattern can take too long to evaluate. Simplify repeated groups such as (a+)+.`
- `Add at least one named group, for example (?<track>...), so extraction has somewhere to put the result.`
- `This server does not support synced rules. The rule is saved on this device only.`

Retroactive application requires scanned count, matched count, and samples before the confirmation button enables. Result copy includes `scanned`, `matched`, and `updated`; do not collapse these into a single success percentage.

### 4.8 Tag clouds and personal tag editor

- Clouds are inline-flex groups of links, sorted alphabetically for predictable scanning. Weight changes font size within a bounded 13-24px range and the visible count; it does not reorder the DOM or trigger animation.
- Each link has an accessible name such as `ambient, 42 tagged items`. Counts remain available in text or accessible description.
- `/tags` includes a tag-name filter. `/tag/[tag]` groups results by Artists, Albums, and Tracks and keeps entity links underlined at rest.
- Entity pages separate `Community tags` from `Your tags`. MusicBrainz community tags are read-only links; personal tags have add/remove controls.
- The editor uses an input, explicit `Add tag`, and optional comma-paste handling. Enter adds; Backspace never removes an existing saved tag without a visible removal action.
- Show limits before input: `Up to 20 tags per item, 48 characters each.` Normalized duplicates display the existing tag rather than creating a second pill.
- Visibility is a labeled select with a consequence summary. Public/Unlisted/Followers-only behavior must follow the amended contract in §12.
- Removal buttons have accessible names `Remove late-night from your tags`. Pending rows remain visible with `Saving…` or `Removing…`; failures restore the prior state and keep the entered tag.

---

## 5. Android information architecture

### Root navigation

| Element                    | Decision                                                                                                                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bottom bar, compact widths | Four tabs in this order: `Turntable`, `Charts`, `Friends`, `Players`. Keep existing Players behavior and avoid a fifth Search or More destination.                                                    |
| Top app bar                | Title for the current root, then 48dp `Search` and `Settings` icon buttons. Turntable may keep the FediScrobble wordmark; other roots use their plain title.                                          |
| Turntable                  | Existing now-playing hero, private/pause controls, and latest 30 spins. `History` replaces the redundant refresh icon in the Recent spins header; pull-to-refresh remains the single refresh gesture. |
| Charts                     | Secondary tabs `Rankings`, `Activity`, `Tags`. Period applies to all three. `Collage` opens from Rankings. Reports open from Activity.                                                                |
| Friends                    | `Spinning now`, recent friend plays, following list, and a `Follow requests` row with a numeric badge. Taste compare lives on the friend detail, not in bottom navigation.                            |
| Players                    | Existing enabled/ignored apps and listener diagnostics. Recognition-app configuration links to Settings > Scrobbling > Music recognition.                                                             |
| Search                     | Full-screen route with back, `My library` / `Global`, grouped results, recent searches, and Random picker when the query is empty. Hide the bottom bar.                                               |
| History                    | Full-screen route from Turntable, with text filter, month/year quick jump, exact date picker, and paginated rows. Hide the bottom bar.                                                                |
| Entity info                | Modal bottom sheet on compact screens, detail pane/route on medium and expanded screens. It opens from any track, artist, album, or album-artist result.                                              |
| Settings and other tools   | Full-screen routes with back. Collage, Rules, Blocklist, Data export, Automation, Appearance, and Network do not add bottom tabs.                                                                     |

Root tab selection preserves each tab's scroll position, selected period, and loaded pages. Back from a detail route restores the origin route and focused item where practical. Medium widths use a navigation rail with the same four destinations; expanded widths use list/detail presentation for Charts, Friends, Players, and Settings.

### Settings tree

The current single long settings page becomes a root of grouped links. Each group has a one-line summary and a 56dp minimum row.

| Root group          | Contents                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `Account & privacy` | Profile/server, default play scope, follow approval, neighbor visibility, web profile/settings, sign out                             |
| `Scrobbling`        | Pause, threshold, YouTube cleanup, player-rating love sync, Music recognition, offline queue, Android permissions                    |
| `Rules & blocklist` | Remembered corrections, Regex cleanup, Rule sync, Blocklist and default block action                                                 |
| `Notifications`     | Ongoing notification and action preference, weekly/monthly/yearly digests, system notification settings                              |
| `Data & backup`     | Local scrobble log, CSV/JSONL export, full JSON backup/restore, server archive link or mobile export when available, clear local log |
| `Appearance & app`  | Theme, Material You, surface blur, Automation, Network proxy, About and protocol information                                         |

Players remains a root tab because enabling sources is a frequent setup task. Rules and Blocklist share one settings group, not one screen. Automation and proxy stay two levels deep and off by default. Every enabled capability has a reachable disable/revoke control in the same group that enabled it.

---

## 6. Android surface specifications

### 6.1 Interactive ongoing notification

Use channel `scrobble_ongoing`, low importance, no sound, no badge, and ongoing only while an active track is being evaluated or has just scrobbled. The setting is off by default.

#### Content layout

- Collapsed: 48dp artwork/fallback, track on one line, artist and player on one line, and status text such as `1:04 / 1:32 until scrobble`, `Scrobbled`, `Paused`, `Scrobble cancelled`, or `Offline - queued`.
- Expanded: add a thin progress indicator with the same numeric status. Progress never replaces the words. Use the app theme tokens for custom content; otherwise allow the system notification text colors.
- Content tap opens Turntable at the active track or its History edit when the track has ended. Stale notification intents must not edit a different current track.

#### Action order and the three-slot limit

| State and preference      | Slot 1 | Slot 2             | Slot 3          |
| ------------------------- | ------ | ------------------ | --------------- |
| Pending track, default    | `Edit` | `Love` or `Unlove` | `Cancel`        |
| Committed track, default  | `Edit` | `Love` or `Unlove` | No third action |
| Show Block action enabled | `Edit` | `Love` or `Unlove` | `Block`         |

Android displays at most three actions in this layout. Do not attempt a fourth slot. `Block` and `Cancel` always remain available from the content destination even when only one appears on the notification.

- `Edit` deep-links to the existing Fix Tag flow before commit and the listen editor after commit. If the track changed, explain that the old track ended and route to its History entry.
- `Love` changes to `Unlove` after success. Pending state is `Loving…`; failure restores the prior label and posts a non-intrusive error state with a retry in Turntable.
- `Cancel` means **cancel this pending scrobble**. It does not skip playback, mute audio, or delete a play already committed to the server. The notification then says `Scrobble cancelled` until the track changes. Once the play has committed, remove the Cancel slot; deletion stays inside History with its confirmation.
- `Block` opens an in-app confirmation prefilled with `Block artist` and `Block track`. Show the selected consequence: `Only skip scrobbling`, `Skip playback`, or `Mute playback`. Do not fire a mute or playback skip from an accidental one-tap notification action.
- The notification's visible action labels use title case. Accessibility descriptions include the track: `Edit metadata for Roygbiv`, `Love Roygbiv`, `Cancel scrobble for Roygbiv`.

#### Permission and lifecycle states

Enabling the preference on API 33+ requests notification permission in context. Denial leaves the preference visibly off and offers `Open notification settings`. Disabling the preference cancels ID 1001 immediately. Pausing scrobbling updates the text rather than posting a second notification. Track change replaces the content atomically so actions cannot target stale metadata.

### 6.2 Entity Info bottom sheet and Open in player

- Compact phones use a modal bottom sheet with a visible Close button and drag handle. Sheet content scrolls independently and supports TalkBack focus containment. Medium/expanded layouts use a detail route or pane.
- Header: 88dp artwork, entity type, two-line title, linked artist/album, total plays, total listeners, and `Your plays` when available.
- Body order: biography and attribution, top tracks/albums/listeners, `Your tags`, optional obsession action, recording details.
- Personal tag rows use 48dp add/remove targets and the same visibility text as Web. Saving failures stay inside the sheet.
- `Open in player` is the primary bottom action. Use `Open in Spotify` when the source package label is known; use `Open in player` with a chooser otherwise. If no compatible player resolves, keep the sheet open and say `No installed player can open this item.`
- The action area has a top divider and opaque themed background. Scroll content receives bottom padding equal to the action area plus safe inset so the final tag and attribution link remain reachable.
- Include `View full details` when the sheet cannot present the entire entity response. Back returns to the exact originating row, chart period, or search query.

### 6.3 Home-screen widgets

#### Compact 2x1

- Left: 64dp album art or deterministic vinyl sleeve.
- Right: two-line track or chart title, one-line artist, and one-line status such as `Now playing`, `Last played 12:40`, or `7 days`.
- Whole-widget tap opens Turntable or the selected chart. Do not put small action buttons inside the root tap area.

#### Expanded 4x2 and larger

- Header row: mode and period, with a 48dp Refresh action and a `View all` text link when the list is clipped by available height.
- Now-playing mode: larger artwork, track/artist, status/progress text, and separate 48dp Love action.
- Top-chart mode: at least two 48dp entity rows with artwork, rank, name, and play count. Add a third row only when available height fits it without compression. Each row opens its entity. Refresh and Love never overlap the row or root hit areas.

#### Configuration and states

- Per-instance controls: mode, period, show album art, show play counts, theme override, and background opacity. Show a live compact and expanded preview using sample data.
- Background opacity applies only to the decorative backdrop. Text, icons, and actions sit on fully opaque surface plates. If the RemoteViews implementation cannot separate those layers, lock the whole-widget opacity to 100% as stated in §12.
- Empty: `No spins yet. Play music in an enabled app.` Offline: `Offline - updated 14:20` with cached content. Signed out: `Sign in to see your spins.` Error: `Could not refresh. Last updated 14:20.`
- Artwork bitmaps remain at or below 256x256px. Fallback vinyl is static and uses the entity seed. No equalizer or rotation animation on the launcher.
- Image descriptions are empty when adjacent text already names the entity; otherwise use `Album cover for [album]` or `Vinyl sleeve placeholder`.

### 6.4 Charts, Friends, Search, and History

- Charts rank rows show current rank, entity, play count, and the same delta text as Web. Activity contains timeline, hourly rhythm, discovery metrics, and reports. Tags contains the bounded cloud. Collage is a preview/share route, not a fourth secondary tab.
- Friends foregrounds people currently playing. Offline friends move to recent plays without a fake live indicator. Compare shows score, shared artists/albums, and fresh picks with text labels.
- Search initial state contains recent searches, `My library` / `Global`, and `Random pick` with Track, Album, Artist, and Loved choices. `Spin another` replaces only the random result and preserves the chosen filters.
- History uses the device timezone, explicit `From` / `To` summaries, and month/year buttons from `calendar_months`. Exact date selection uses the platform date picker, never raw ISO text entry.
- Row overflow order: `Info`, `Love/Unlove`, `Edit`, `Share`, `Delete`. Delete stays last with its destructive label and confirmation.

---

## 7. Android theme tokens

Nocturnal remains the default and matches Web. Dark/OLED is a separate fixed dark choice. Light uses a warm sleeve-paper canvas rather than a pure white app. System follows the OS using Light and Nocturnal. Material You is a color source on API 31+, with fixed-theme fallback below API 31.

### Semantic palette

| Token                    | Nocturnal | Dark/OLED | Light     |
| ------------------------ | --------- | --------- | --------- |
| `canvas`                 | `#0B0E13` | `#000000` | `#F4F1EA` |
| `surface`                | `#121721` | `#0B0E13` | `#FFFFFF` |
| `surfaceRaised`          | `#181F2C` | `#121721` | `#E9E5DC` |
| `surfaceInput`           | `#0D1118` | `#05070A` | `#FFFFFF` |
| `surfaceCode`            | `#090C11` | `#05070A` | `#E9E5DC` |
| `line`                   | `#232D3F` | `#232D3F` | `#C9C2B6` |
| `controlBorder`          | `#6B80A3` | `#6B80A3` | `#737B88` |
| `ink`                    | `#F4F7FB` | `#F4F7FB` | `#151A23` |
| `muted`                  | `#9AA7BD` | `#9AA7BD` | `#525D6D` |
| `accent`                 | `#2EE5B5` | `#2EE5B5` | `#00745C` |
| `accentHover`            | `#57F0C7` | `#57F0C7` | `#005F4B` |
| `accentInk` / `onAccent` | `#051C16` | `#051C16` | `#FFFFFF` |
| `accentContainer`        | `#133831` | `#133831` | `#C8F4E5` |
| `onAccentContainer`      | `#2EE5B5` | `#2EE5B5` | `#063D31` |
| `warm`                   | `#FF8A5B` | `#FF8A5B` | `#A33D17` |
| `warmContainer`          | `#33201B` | `#33201B` | `#F8D8CA` |
| `onWarmContainer`        | `#FF8A5B` | `#FF8A5B` | `#64250D` |
| `gold`                   | `#F7C95C` | `#F7C95C` | `#6B4B00` |
| `goldContainer`          | `#332C16` | `#332C16` | `#F5E7B4` |
| `onGoldContainer`        | `#F7C95C` | `#F7C95C` | `#4D3700` |
| `danger`                 | `#FF7A8A` | `#FF7A8A` | `#A91F36` |
| `dangerContainer`        | `#3A171D` | `#3A171D` | `#F9D7DC` |
| `onDangerContainer`      | `#FF7A8A` | `#FF7A8A` | `#771225` |
| `onDanger`               | `#2B070C` | `#2B070C` | `#FFFFFF` |
| `focusRing`              | `#2EE5B5` | `#2EE5B5` | `#00745C` |

`controlBorder` deliberately replaces the current Android `#566988`. The current token measures 2.97:1 on `#181F2C`; `#6B80A3` matches the Web token and passes the UI boundary floor on all fixed dark surfaces.

### Material 3 mapping

- `background = canvas`, `onBackground = ink`
- `surface = surface`, `surfaceVariant = surfaceRaised`, `onSurface = ink`, `onSurfaceVariant = muted`
- `primary = accent`, `onPrimary = onAccent`, `primaryContainer = accentContainer`, `onPrimaryContainer = onAccentContainer`
- `secondary = warm`, `secondaryContainer = warmContainer`, `onSecondaryContainer = onWarmContainer`
- `tertiary = gold`, `tertiaryContainer = goldContainer`, `onTertiaryContainer = onGoldContainer`
- `error = danger`, `onError = onDanger`, `errorContainer = dangerContainer`, `onErrorContainer = onDangerContainer`
- `outline = controlBorder`, `outlineVariant = line`
- `surfaceContainerLow` maps to input/code only where that distinction is useful; do not invent additional one-off hex values inside screens.

Material You supplies the corresponding dynamic M3 roles from `dynamicDarkColorScheme` or `dynamicLightColorScheme`. Extended semantic colors use the checked dark or light values above. Dynamic mode preserves OLED's black canvas when OLED is explicitly selected. API 26-30 always uses fixed schemes. Dynamic colors never replace semantic icons, delta arrows, visibility labels, or chart values.

Surface blur is optional on API 31+, defaults off, and is forced off when `ANIMATOR_DURATION_SCALE == 0f`. Text and controls retain fully opaque surface plates under every wallpaper and blur configuration. System bar light/dark style follows the effective scheme. Widget and notification XML colors come from the same semantic values; no second palette.

### Design-time contrast evidence

Ratios were computed with the profile's dependency-free WCAG contrast checker against the pairs the UI will actually render.

| Pair                                          |   Ratio |
| --------------------------------------------- | ------: |
| Nocturnal ink on canvas                       | 17.99:1 |
| Nocturnal muted on raised                     |  6.79:1 |
| Nocturnal mint on card                        | 11.10:1 |
| Nocturnal control border on raised            |  4.12:1 |
| Nocturnal `onAccent` on mint                  | 10.97:1 |
| Nocturnal danger on card                      |  7.18:1 |
| OLED muted on card                            |  7.95:1 |
| Light ink on canvas                           | 15.46:1 |
| Light muted on raised                         |  5.31:1 |
| Light accent on card                          |  5.75:1 |
| Light `onAccent` on accent                    |  5.75:1 |
| Light control border on raised                |  3.40:1 |
| Light danger on card                          |  7.15:1 |
| Light `onAccentContainer` on accent container | 10.19:1 |
| Light `onWarmContainer` on warm container     |  8.64:1 |
| Light `onGoldContainer` on gold container     |  9.11:1 |
| Light `onDangerContainer` on danger container |  8.32:1 |

This is token-pair evidence, not an implementation conformance claim. Dynamic themes, text over artwork, transparency, forced colors, and final computed colors still require runtime checks.

---

## 8. Accessibility and interaction acceptance contract

### Web

- All inline entity, attribution, timestamp, metadata, and recovery links use `.fs-link` or `.fs-link-muted` with a resting underline. Navigation chrome and standalone buttons use their existing selected/focus treatments.
- Text reaches 4.5:1 for normal sizes. Meaningful control borders, focus rings, chart marks, and selected outlines reach 3:1 against adjacent colors.
- Coarse-pointer standalone controls have a 44px product target. Compact ghost-button visuals may stay compact inside that hit area.
- Every dialog has a visible Close path, intentional initial focus, contained Tab/Shift+Tab, Escape behavior, inert background, and focus restoration to the invoking control.
- Route changes update title and main heading. Back/forward restores filters, pagination, and focus context without discarding an edit draft.
- Test 390px and 1440px, plus 320px reflow and 200% text. Check empty, loading, error, dense, long-name, offline, and signed-out states.
- `prefers-reduced-motion` and the in-app motion preference stop vinyl rotation, equalizer motion, count-up values, drawer slides, chart growth, and cloud motion. State remains understandable in the static frame.
- Browser QA uses real geometry and `elementFromPoint` on nav, pagination, dialog controls, chart days, and final list rows. Fixed/sticky chrome must not occlude the target.

### Android

- Every interactive row, chip, icon button, switch, notification action entry point, and widget action has at least a 48dp target. Visual icons may remain 16-24dp inside it.
- Interactive icons have purposeful content descriptions. Decorative artwork and equalizer bars are excluded from semantics. Status dots always have adjacent text.
- Test compact widths 320dp and 390dp, medium 600dp, expanded 840dp, font scaling, orientation change, TalkBack order, and keyboard/D-pad where supported.
- Bottom sheets keep focus within the sheet, expose a Close action, restore focus on dismiss, and keep final content above the action area and IME.
- Reduced motion disables rotation, equalizer animation, chart growth, tab transitions, and blur. No interaction requires an animated gesture.
- Rank deltas, live/offline state, privacy scope, rule enabled state, sync state, and validation all have text or icon-plus-text equivalents.
- Compose previews and screenshot tests cover Light, Nocturnal, OLED, System, and Material You. Compute contrast for dynamic and XML/RemoteViews colors rather than assuming the Compose palette covers them.

### Shared state matrix

| State                | Required behavior                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Loading              | Preserve geometry, show skeleton/progress, never show fabricated zeroes                                           |
| Empty                | Explain absence and offer the next valid action                                                                   |
| Error                | Name the failed operation, preserve input/content, offer retry or a usable fallback                               |
| Offline              | Show cached/stale status with last update where known; queue mutations only when the product contract supports it |
| Permission denied    | Explain the missing capability and provide system-settings recovery; do not display an enabled fake state         |
| Missing/private      | Use the specified 404 behavior without leaking private metadata                                                   |
| Dense/long text      | Wrap essential names, keep values associated with labels, avoid horizontal page overflow                          |
| Mutation pending     | Keep prior content visible, prevent duplicate commit, expose pending text                                         |
| Partial sync failure | Keep the successful local result, identify the remaining sync issue and status path                               |

---

## 9. Copy deck

Use these labels consistently across platforms.

| Situation                  | Copy                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Live connected             | `Live`                                                                                                        |
| Live paused                | `Paused - N new plays waiting`                                                                                |
| Live reconnecting          | `Reconnecting to live updates. Loaded listens are still available.`                                           |
| Entity bio unavailable     | Omit the block; no error copy                                                                                 |
| Search failure             | `Search could not finish. Your query is still here. Try again.`                                               |
| MusicBrainz failure        | `MusicBrainz could not be reached. Your edits are still here. Retry the lookup or save without external IDs.` |
| Rule future-only save      | `Rule saved. It will apply to new plays as they arrive.`                                                      |
| Retroactive dry run        | `Scanned 412 plays. 28 match. Review the samples before updating them.`                                       |
| Local-only rule sync       | `This server does not support synced rules. The rule is saved on this device only.`                           |
| Cancel notification action | `Cancel pending scrobble for [track]`                                                                         |
| Block consequence          | `Choose what to block and what should happen. Playback changes begin only after you confirm.`                 |
| Widget offline             | `Offline - updated [time]`                                                                                    |
| Player unavailable         | `No installed player can open this item.`                                                                     |
| Generic save failure       | `Could not save. Your changes are still here. Try again.`                                                     |

Avoid protocol jargon in primary copy. `ActivityPub`, `ATProto`, `ReDoS`, `RemoteViews`, and named capture syntax belong in the relevant technical disclosure with a plain explanation.

---

## 10. Implementation handoff order

### Web Wave 1

1. Establish primary IA, Search combobox, responsive page frame, and shared listen/entity rows.
2. Build the three entity heroes and their missing-data states.
3. Build the permanent listen page and clickable timestamp contract.
4. Build `/listens` with stable pause buffering, explicit pagination, and restrained announcements.

### Web Wave 2

1. Add rank deltas and the report structure before drawing additional chart decoration.
2. Add personal tags with explicit visibility and pending/error behavior.
3. Add the simple listen editor first, then MusicBrainz matching, then broader application.
4. Add exact rules, sample-tested regex rules, dry-run retroactive application, and finally bulk delete.
5. Resolve the plan conflicts in §12 before binding album artist, unlisted-tag visibility, and report timezone behavior.

### Android Wave 1

1. Replace the raised-surface control-border failure with `#6B80A3` and introduce semantic theme roles without changing the default Nocturnal appearance.
2. Implement the notification content and three-slot action matrix, including Cancel/Block semantics and stale-track handling.
3. Split Settings into the grouped root while adding Rules, Blocklist, Notifications, and Data & backup destinations.
4. Keep rule presets and sample testing ahead of regex syntax.

### Android Wave 2

1. Add the four-tab root and state-restoring detail routes.
2. Add Entity Info, History, Search/Random, Charts, and Friends using the shared row and delta contracts.
3. Add widgets with separate touch targets and contrast-safe opacity.
4. Finish Light/OLED/System/Material You themes, then validate dynamic/XML/RemoteViews colors and reduced-motion behavior.

---

## 11. Direction acceptance checklist

A downstream creative review should return DRIFTED if any of these are missing:

- [ ] Entity heroes read as artwork + title + liner-note annotations, with no generic KPI-card row.
- [ ] Repeated listens use a consistent row with entity links and permanent timestamp links.
- [ ] `/listens` pause/resume has text state, buffered count, stable reading position, and no per-track screen-reader flood.
- [ ] Reports expose values and data alternatives; rank changes have arrows plus words and previous/current rank context.
- [ ] MusicBrainz, bulk actions, and regex use progressive disclosure with visible consequences and preserved drafts.
- [ ] Personal and community tags are distinct; visibility and removal states are explicit.
- [ ] Android has exactly four bottom destinations: Turntable, Charts, Friends, Players. Search and Settings remain top actions.
- [ ] Pending notifications use Edit, Love, Cancel by default; Block replaces Cancel by preference. Committed notifications remove Cancel. Cancel never controls playback or deletes a committed play.
- [ ] Info sheet keeps tags and Open in player reachable above the action area and IME.
- [ ] Widgets provide compact and expanded layouts, static vinyl fallback, 48dp actions, and contrast-safe opacity.
- [ ] Inline links keep resting underlines, Android targets reach 48dp, reduced motion is respected, and no meaning is color-only.
- [ ] 390px mobile and 1440px desktop Web layouts pass real geometry/hit testing; 320px reflow and dense states remain usable.

---

## 12. PLAN CONFLICT

These items require an orchestrator amendment to the binding specs. The visual direction can proceed, but the affected data behavior should not be silently inferred by implementers.

### PC-1: `track_mbid` is still absent from the Web ingestion extension list

**Evidence:** Web spec §3.2 adds `scrobbles.trackMbId`, while §4.2E lists `artist_mbids`, `isrc`, `origin_url`, and `media_player` for `POST /1/submit-listens` without `track_mbid`. Android spec §4.2 Gap #3 already flags the same mismatch.

**Smallest amendment:** Add `additional_info.track_mbid` to the Web Wave 2 ingestion/read contract and persist it into `scrobbles.trackMbId`, including mobile submit, listen detail, export, and edit tests.

### PC-2: Album artist and extraction contracts do not match across the specs

**Evidence:** Web spec §3.5 allows regex fields `track | artist | album` and named groups for those three fields. Android Wave 1 requires `albumArtist`, `applyToAlbumArtist`, `extractSourceField = track | artist | album | combined`, and `(?<albumArtist>...)` extraction. The Web additions also lack a persistent album-artist scrobble field.

**Smallest amendment:** For Web Wave 2, add nullable `album_artist` persistence with a Drizzle `albumArtist` property. Add `album_artist` to JSON rule target/replacement fields and API payloads, `albumArtist` as the shared named capture group, and `extract_source_field` with the same four values as Android. Carry album artist through submit, PATCH, listen detail, entity response where applicable, rule dry-run, and exports. Keep JSON `album_artist`, named group `albumArtist`, and Kotlin property `albumArtist` as the explicit mapping.

### PC-3: Unlisted tags conflict with the existing Unlisted privacy meaning

**Evidence:** The README says Unlisted stays out of the global Club/charts/relays and is available through direct lookup. Web spec §4.2A currently puts public **and unlisted** tags into `/tags`, `/tag/[tag]`, and global folksonomy responses.

**Smallest amendment:** Restrict global tag clouds, global tag-result counts, and `/api/v1/tags/[tag]` to `public` tags. Keep `unlisted` tags on direct entity/profile/tag-owner views allowed by the existing visibility rules. Keep `followers` tags limited to owner/accepted followers. Show this exact behavior in the tag editor's visibility summary.

### PC-4: Whole-widget opacity from 0 to 100% cannot guarantee contrast

**Evidence:** Android `WidgetConfigEntity.bgOpacityPercent` allows `0..100`. Arbitrary launcher wallpaper can make either light or dark text unreadable when the whole surface becomes transparent.

**Smallest amendment:** Define the preference as decorative-backdrop opacity and require a fully opaque surface plate behind every text/icon/action. If RemoteViews cannot separate those layers, lock the effective whole-widget value to `100` while retaining the stored integer for forward compatibility. Test worst-case black and white wallpapers.

### PC-5: Report timezone semantics are ambiguous

**Evidence:** Web activity accepts `tz_offset` described only as minutes east/west of UTC, while the report returns `peak_hour_utc`. The scrobble clock needs one signed convention and a clear local/UTC label to avoid drawing the peak in the wrong hour.

**Smallest amendment:** Rename the input contract to `tz_offset_minutes`, defined as minutes to add to UTC to produce local time, and return `peak_hour_local` plus `peak_day_of_week_local`. If compatibility requires the old names, state their exact sign and label the clock `UTC` everywhere. Web and Android must use the same convention and test at a non-UTC midnight boundary.

---

**Final direction:** Build the sleeve and ledger first. Keep the workbench available, quiet, and explicit. That is how parity adds depth without turning FediScrobble into another dashboard.
