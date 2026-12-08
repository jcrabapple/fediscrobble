# `fediscrobble-pill`

Zero-dependency TypeScript/ESM client SDK and `<fediscrobble-pill>` Web Component for showing **what a Fediverse user was listening to when they wrote a post** (or what they're spinning right now on their profile).

Designed for Fediverse clients like **Solarium**, **Elk**, **Phanpy**, **Mammut**, and personal blogs.

## How It Works (Zero Server Forks)

1. A user adds their FediScrobble profile link (e.g. `https://fediscrobble.snakepit.us/users/jason`) to a Mastodon / GoToSocial profile metadata field (`rel="me"`).
2. Your client calls `discoverFediScrobbleProfile(status.account.fields)` — using data already present on every Mastodon status payload.
3. For each post, call `client.getListeningAt(profile, status.created_at)` (or render `<fediscrobble-pill>`). Concurrent calls for the same author on a timeline are **automatically coalesced into a single batched CORS request** (`POST /api/v1/actors/{handle}/at`) and cached in memory.
4. If the author wasn't listening to music within ±5 minutes of that post (or their plays are `followers`-only), the pill stays hidden cleanly.

## Quick Start (Web Component)

```ts
import { discoverFediScrobbleProfile, registerFediScrobblePillElement } from 'fediscrobble-pill';

registerFediScrobblePillElement();
```

In your post component (Svelte / Solarium example):

```svelte
<script lang="ts">
	import { discoverFediScrobbleProfile } from 'fediscrobble-pill';
	let { status } = $props();
	let scrobbleProfile = $derived(discoverFediScrobbleProfile(status.account.fields));
</script>

{#if scrobbleProfile}
	<fediscrobble-pill
		origin={scrobbleProfile.origin}
		handle={scrobbleProfile.handle}
		ts={status.created_at}
	></fediscrobble-pill>
{/if}
```

Or drop directly into any HTML page via ESM:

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

<!-- Live Now Playing profile pill (omit ts) -->
<fediscrobble-pill origin="https://fediscrobble.snakepit.us" handle="jason"></fediscrobble-pill>
```

## Headless / Custom UI Usage

```ts
import { FediScrobbleClient, discoverFediScrobbleProfile } from 'fediscrobble-pill';

const fediScrobble = new FediScrobbleClient({ windowSeconds: 300 });

const profile = discoverFediScrobbleProfile(status.account.fields);
if (profile) {
	const track = await fediScrobble.getListeningAt(profile, status.created_at);
	if (track) {
		console.log(`♫ ${track.artist} — ${track.track}`);
	}
}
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

## License

MIT
