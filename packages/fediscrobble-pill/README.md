# `fediscrobble-pill`

Zero-dependency TypeScript/ESM client SDK and `<fediscrobble-pill>` Web Component for showing **what a Fediverse user was listening to when they wrote a post** (or what they're spinning right now on their profile).

Designed for Fediverse clients like **Solarium**, **Elk**, **Phanpy**, **Mammut**, and personal blogs.

## Highlights (`v0.2.0`)

- **Zero server forks**: Discovers a user's FediScrobble profile from standard Mastodon/GoToSocial `account.fields` (`rel="me"`) or labeled links in `account.note` (supports both `/users/{handle}` and `/@{handle}`, including arbitrary self-hosted custom domains).
- **Timeline micro-batching**: Concurrent `getListeningAt()` calls across timeline cards coalesce automatically (25ms window) into 1 batched `POST /api/v1/actors/{handle}/at` per author (up to 50 timestamps/request).
- **Built-in resilience**: 2.5s default `AbortController` timeout, 60s per-origin backoff if a self-hosted server is offline, and TTL caching (1h historical / 30s live).
- **Privacy & preference helpers**: Built-in `shouldShowPostListeningPill()` skips direct messages (`visibility === 'direct'`) and supports `originalPostsOnly` (hide on replies & quote posts), `requireVerified`, and `hide-artwork`.

## Quick Start (Headless / Custom UI)

```ts
import {
	FediScrobbleClient,
	DEFAULT_FEDISCROBBLE_PREFERENCES,
	discoverFediScrobbleProfile,
	shouldShowPostListeningPill
} from 'fediscrobble-pill';

const fediScrobble = new FediScrobbleClient({
	windowSeconds: 300,
	batchDelayMs: 25,
	timeoutMs: 2500,
	originBackoffMs: 60_000
});

const prefs = { ...DEFAULT_FEDISCROBBLE_PREFERENCES, originalPostsOnly: true };

if (shouldShowPostListeningPill(status, prefs)) {
	const profile = discoverFediScrobbleProfile(status.account.fields, {
		note: status.account.note,
		requireVerified: prefs.requireVerified
	});
	if (profile) {
		const track = await fediScrobble.getListeningAt(profile, status.created_at);
		if (track) {
			console.log(`♫ ${track.artist} — ${track.track}`);
		}
	}
}
```

## Quick Start (Shadow DOM Web Component)

```html
<script type="module">
	import { registerFediScrobblePillElement } from 'https://fediscrobble.snakepit.us/sdk/fediscrobble-pill.js';
	registerFediScrobblePillElement();
</script>

<!-- Post-time listening pill -->
<fediscrobble-pill
	origin="https://fediscrobble.snakepit.us"
	handle="jason"
	ts="2026-12-08T17:15:00Z"
></fediscrobble-pill>

<!-- Live Now Playing profile pill (omit ts; optional hide-artwork attribute) -->
<fediscrobble-pill
	origin="https://fediscrobble.snakepit.us"
	handle="jason"
	hide-artwork
></fediscrobble-pill>
```

## Theming `<fediscrobble-pill>`

Customize with standard CSS custom properties:

```css
fediscrobble-pill {
	--fs-pill-bg: rgba(20, 184, 166, 0.08);
	--fs-pill-bg-hover: rgba(20, 184, 166, 0.16);
	--fs-pill-border: rgba(45, 212, 191, 0.3);
	--fs-pill-text: #e4e4e7;
	--fs-pill-accent: #2dd4bf;
	--fs-pill-radius: 9999px;
}
```

## Full Client Integration & Privacy Guide

See **[docs/fediverse-client-integration.md](../../docs/fediverse-client-integration.md)** for the complete protocol spec, recommended user settings, and native Swift/Kotlin reference clients.

## License

MIT
