<script lang="ts">
	import { resolve } from '$app/paths';
	import CopyButton from '#lib/components/CopyButton.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const firstPartyApps = [
		{
			name: 'FediScrobble for Android',
			platforms: 'Android',
			tagline:
				'1-tap Fediverse sign-in, interactive now-playing notification, widget, and offline queue.',
			highlights: [
				'Automatic playback detection across Android music players with per-app toggles',
				'Built-in offline queue, regex/exact tag edit rules, and quick spin sharing',
				'Signed FOSS APK releases with Obtainium support — zero tracking or Play Services'
			],
			primaryHref: 'https://github.com/jcrabapple/fediscrobble-android/releases',
			primaryLabel: 'Download APK',
			repoHref: 'https://github.com/jcrabapple/fediscrobble-android'
		},
		{
			name: 'FediScrobble Browser Extension',
			platforms: 'Chrome · Brave · Edge · Firefox',
			tagline: 'Manifest V3 extension that scrobbles directly from your browser music tabs.',
			highlights: [
				'Supports YouTube Music, Spotify Web, Bandcamp, SoundCloud, Apple Music, Tidal, Deezer, Qobuz, YouTube & SomaFM',
				'Live Now Playing popup with Love, Skip, Pause, and per-site enable/disable toggles',
				'Offline retry queue and support for custom self-hosted FediScrobble servers'
			],
			primaryHref: 'https://github.com/jcrabapple/fediscrobble-extension/releases',
			primaryLabel: 'Download extension',
			repoHref: 'https://github.com/jcrabapple/fediscrobble-extension'
		},
		{
			name: 'FediScrobble Desktop',
			platforms: 'macOS · Linux · Windows',
			tagline:
				'Lightweight Rust + Tauri tray app with 1-click browser sign-in and native OS media detection.',
			highlights: [
				'Linux D-Bus MPRIS2 (Spotify, Strawberry, VLC, Cider, MPD), Windows SMTC, and macOS (Apple Music, Spotify, Swinsian, VOX)',
				'Lives quietly in your system tray / menu bar with per-player checkboxes',
				'1-click Fediverse browser sign-in (PKCE) plus persistent offline retry queue'
			],
			primaryHref: 'https://github.com/jcrabapple/fediscrobble-desktop/releases',
			primaryLabel: 'Download app',
			repoHref: 'https://github.com/jcrabapple/fediscrobble-desktop'
		}
	] as const;

	const thirdPartyApps = [
		{
			name: 'Pano Scrobbler',
			platforms: 'Android · Linux · Windows',
			protocol: 'ListenBrainz v1',
			summary:
				'Add a custom ListenBrainz server pointing at your FediScrobble URL. Supports recent scrobbles, charts, following, love, and delete natively.'
		},
		{
			name: 'Web Scrobbler',
			platforms: 'Chrome · Firefox · Safari · Edge',
			protocol: 'ListenBrainz v1',
			summary:
				'Open Options, Accounts, and ListenBrainz to set your custom server URL and scrobble token and scrobble from hundreds of web players.'
		},
		{
			name: 'Navidrome, Jellyfin, Symfonium & Feishin',
			platforms: 'Self-hosted servers & mobile',
			protocol: 'ListenBrainz v1',
			summary:
				'Point built-in ListenBrainz settings to your FediScrobble server URL and paste your personal scrobble token.'
		},
		{
			name: 'Plex Media Server',
			platforms: 'Plex Pass webhook',
			protocol: 'Webhook',
			summary:
				'Copy your personal Plex webhook URL from Settings and paste it in Plex Account Webhooks (tracks music plays and ignores video).'
		},
		{
			name: 'mpdscribble, Audacious & Last.fm apps',
			platforms: 'Linux · Desktop · Legacy',
			protocol: 'Audioscrobbler /2.0/',
			summary:
				'Connect legacy Last.fm 2.0 scrobblers to /2.0/ using your FediScrobble username and your scrobble token as the password.'
		},
		{
			name: 'Continuous Streaming Sync',
			platforms: 'Last.fm · ListenBrainz · Spotify',
			protocol: 'Built-in poller',
			summary:
				'Already scrobbling to Last.fm, ListenBrainz, or Spotify? Mirror your listens automatically from the Streaming sync tab in Settings.'
		}
	] as const;
</script>

<svelte:head>
	<title>Apps &amp; Extensions · FediScrobble</title>
	<meta
		name="description"
		content="Scrobble to FediScrobble from Android, Chrome, Firefox, macOS, Linux, Windows, and compatible ListenBrainz, Last.fm, and Plex music players."
	/>
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="FediScrobble" />
	<meta property="og:title" content="Apps & Extensions · FediScrobble" />
	<meta
		property="og:description"
		content="Scrobble to FediScrobble from Android, Chrome, Firefox, macOS, Linux, Windows, and compatible ListenBrainz, Last.fm, and Plex music players."
	/>
	<meta property="og:url" content={`${data.publicOrigin}/apps`} />
	<link rel="canonical" href={`${data.publicOrigin}/apps`} />
	<meta property="og:image" content={`${data.publicOrigin}/og-card.png`} />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta
		property="og:image:alt"
		content="FediScrobble — Federated music scrobbling & live listening club"
	/>
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content="Apps & Extensions · FediScrobble" />
	<meta
		name="twitter:description"
		content="Scrobble to FediScrobble from Android, Chrome, Firefox, macOS, Linux, and Windows."
	/>
	<meta name="twitter:image" content={`${data.publicOrigin}/og-card.png`} />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm mb-10 p-6 sm:p-8">
		<div class="flex flex-wrap items-start justify-between gap-6">
			<div class="max-w-2xl">
				<h1 class="fs-display">Apps &amp; extensions</h1>
				<p class="fs-body mt-3 max-w-[62ch] [text-wrap:pretty] text-[var(--fs-muted)]">
					Scrobble automatically from Android, your web browser, macOS, Linux, Windows, or any
					ListenBrainz, Last.fm 2.0, and Plex player — all pointed at your FediScrobble server.
				</p>
			</div>

			<div class="w-full max-w-sm rounded-xl border border-[var(--fs-line)] bg-[#090c11] p-3.5">
				<span
					class="block text-[0.6875rem] font-medium tracking-wide text-[var(--fs-muted)] uppercase"
				>
					Server URL
				</span>
				<div class="mt-1 flex items-center justify-between gap-2">
					<code class="fs-meta font-mono [overflow-wrap:anywhere] text-[var(--fs-accent)]">
						{data.origin}
					</code>
					<CopyButton
						text={data.origin}
						label="Copy"
						copiedLabel="Copied"
						successAnnouncement="Copied FediScrobble server URL"
						class="fs-btn-ghost min-h-8 shrink-0 px-3 py-1 text-xs"
					/>
				</div>
				<p class="fs-meta mt-2 text-[var(--fs-muted)]">
					{#if data.viewer}
						Need a scrobble token? Generate or rotate one in
						<a href={resolve('/settings')} class="fs-link">Settings</a>.
					{:else}
						<a href={resolve('/')} class="fs-link">Sign in with your Fediverse handle</a> to get your
						personal scrobble token.
					{/if}
				</p>
			</div>
		</div>
	</section>

	<!-- First-party FediScrobble Apps -->
	<section class="mb-12">
		<div class="mb-5">
			<h2 class="fs-h2">Official FediScrobble apps</h2>
			<p class="fs-body mt-1 text-[var(--fs-muted)]">
				Open-source scrobblers built specifically for FediScrobble — works with
				<strong class="text-[var(--fs-ink)]">fediscrobble.app</strong> and any self-hosted instance.
			</p>
		</div>

		<div class="grid grid-cols-1 gap-5 lg:grid-cols-3">
			{#each firstPartyApps as app (app.name)}
				<article class="fs-panel flex flex-col justify-between p-6">
					<div>
						<span
							class="inline-block rounded-full border border-[var(--fs-accent)]/35 bg-[var(--fs-accent)]/10 px-2.5 py-0.5 text-xs font-semibold text-[var(--fs-accent)]"
						>
							{app.platforms}
						</span>
						<h3 class="fs-h2 mt-3">{app.name}</h3>
						<p class="fs-meta mt-1.5 [text-wrap:pretty] text-[var(--fs-muted)]">{app.tagline}</p>

						<ul class="fs-meta mt-4 space-y-2 text-[var(--fs-ink)]/90">
							{#each app.highlights as item (item)}
								<li class="flex items-start gap-2">
									<span class="mt-0.5 text-[var(--fs-accent)]" aria-hidden="true">·</span>
									<span class="[text-wrap:pretty]">{item}</span>
								</li>
							{/each}
						</ul>
					</div>

					<div
						class="mt-6 flex flex-wrap items-center gap-2.5 border-t border-[var(--fs-line)] pt-4"
					>
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a
							href={app.primaryHref}
							target="_blank"
							rel="noopener noreferrer"
							class="fs-btn-primary text-sm whitespace-nowrap"
						>
							{app.primaryLabel}
							<span aria-hidden="true">↗</span>
						</a>
						<a
							href={app.repoHref}
							target="_blank"
							rel="noopener noreferrer"
							class="fs-btn-ghost text-sm whitespace-nowrap"
						>
							GitHub
							<span aria-hidden="true">↗</span>
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
				</article>
			{/each}
		</div>
	</section>

	<!-- Compatible Third-Party Scrobblers -->
	<section class="fs-panel mb-12 p-6 sm:p-8">
		<div class="flex flex-wrap items-end justify-between gap-3">
			<div>
				<h2 class="fs-h2">Compatible third-party scrobblers &amp; servers</h2>
				<p class="fs-body mt-1 text-[var(--fs-muted)]">
					FediScrobble implements ListenBrainz v1 (<code>/1/</code>), Last.fm Audioscrobbler 2.0 (<code>
						/2.0/
					</code>), and Plex webhooks out of the box.
				</p>
			</div>
			<a
				href="https://github.com/jcrabapple/fediscrobble#step-3-connect-the-music-apps-you-already-use"
				target="_blank"
				rel="noopener noreferrer"
				class="fs-link fs-meta"
			>
				Full setup guide <span aria-hidden="true">↗</span>
			</a>
		</div>

		<div
			class="mt-6 grid grid-cols-1 gap-4 border-t border-[var(--fs-line)] pt-6 md:grid-cols-2 lg:grid-cols-3"
		>
			{#each thirdPartyApps as item (item.name)}
				<div class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/40 p-4">
					<div class="flex items-start justify-between gap-2">
						<h3 class="fs-body font-semibold text-[var(--fs-ink)]">{item.name}</h3>
						<span
							class="shrink-0 rounded-md border border-[var(--fs-line)] bg-[#090c11] px-2 py-0.5 font-mono text-[11px] text-[var(--fs-accent)]"
						>
							{item.protocol}
						</span>
					</div>
					<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">{item.platforms}</p>
					<p class="fs-meta mt-2.5 [text-wrap:pretty] text-[var(--fs-ink)]/85">{item.summary}</p>
				</div>
			{/each}
		</div>
	</section>

	<!-- Fediverse Client Listening Pills -->
	<section class="fs-panel p-6 sm:p-8">
		<div class="flex flex-wrap items-center justify-between gap-4">
			<div class="max-w-2xl">
				<h2 class="fs-h2">Fediverse clients with Listening Pills</h2>
				<p class="fs-body mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
					Add your FediScrobble profile link to your Mastodon or GoToSocial metadata fields so
					supporting apps like
					<a
						href="https://github.com/jcrabapple/solarium"
						target="_blank"
						rel="noopener noreferrer"
						class="fs-link"
					>
						Solarium
					</a>
					display live Now Playing badges and subtle post-time listening pills without cluttering your
					posts.
				</p>
			</div>
			<a href={resolve('/developers')} class="fs-btn-ghost shrink-0">
				Client developer SDK &amp; playground
				<span aria-hidden="true">→</span>
			</a>
		</div>
	</section>
</main>
