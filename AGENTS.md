# AGENTS.md — FediScrobble

Shared project instructions for **Hermes Agent** and **Google Antigravity**.

## Overview & Hosting

- **Project**: FediScrobble — lightweight ActivityPub music scrobbler and social listening-club app (inspired by teal.fm).
- **Production Domain**: `https://fediscrobble.snakepit.us`
- **Canonical Plan & Phase Handoffs**: Stored in OpenKnowledge at `/var/home/jason/Documents/Obsidian Vault/OpenKnowledge/Projects/FediScrobble - Plan.md`.
  - **Required workflow rule**: After completing each phase (Phase 0, 1, 2, 3, 4), update the OpenKnowledge plan doc with:
    1. Checked-off tasks for the completed phase.
    2. A concrete **Handoff** section for the next phase (files changed, test counts, DB/env notes, and exact next steps).

## Tech Stack

- **Web & Backend**: SvelteKit (TypeScript, `@sveltejs/adapter-node`) + Tailwind CSS v4
- **ActivityPub**: Fedify 2.x (`@fedify/fedify`, `@fedify/vocab`, `@fedify/sveltekit`, `@fedify/sqlite`)
- **Database**: SQLite + Drizzle ORM (`better-sqlite3` for Drizzle, built-in `node:sqlite` `DatabaseSync` for Fedify's `SqliteKvStore` and `SqliteMessageQueue`, both sharing `DATABASE_URL` in `WAL` mode with `busy_timeout = 5000`).
- **Testing**: Vitest (`pnpm test`), `svelte-check` (`pnpm check`), ESLint + Prettier (`pnpm lint`).

## Common Commands

```bash
pnpm dev          # Start local dev server (:5173)
pnpm db:push      # Push Drizzle schema to SQLite
pnpm check        # SvelteKit sync + TypeScript check
pnpm lint         # Prettier + ESLint check
pnpm test         # Run Vitest unit/integration suite
pnpm build        # Production Node build (build/)
```

## Coding Conventions

- Never commit `.env` or `data/*.db*`.
- Always set `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 5000` on SQLite connections.
- Keep ActivityPub (`Listen` + `Audio`) aligned with `fm.teal.feed.play` + MusicBrainz IDs, and keep human-readable Mastodon posts (`Note` + `Image`) noise-free (opt-in weekly collages / manual spin shares).
- Use `PUBLIC_ORIGIN` (defaults to `https://fediscrobble.snakepit.us`) when generating ActivityPub actor URIs and OAuth redirect URIs in production.
