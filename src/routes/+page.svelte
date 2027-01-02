<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import CopyButton from '#lib/components/CopyButton.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import { announcePolite } from '#lib/announcer.svelte';
	import {
		albumHref,
		artistHref,
		formatUtcTimestamp,
		listenPermalinkHref,
		trackHref
	} from '#lib/entity-urls';
	import { LEADERBOARD_PERIODS } from '#lib/stats-period';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let signingIn = $state(false);
	let hasSubmittedLogin = $state(false);
	let handleValue = $derived(
		form && 'handle' in form && typeof form.handle === 'string' ? form.handle : ''
	);
	let authError = $derived(
		form && 'error' in form && typeof form.error === 'string'
			? form.error
			: hasSubmittedLogin
				? null
				: data.authError
	);
	let generatedToken = $state<string | null>(null);
	let generating = $state(false);
	let tokenError = $state<string | null>(null);
	let visError = $state<string | null>(null);
	let savingVis = $state(false);
	let activeChart = $state<'artists' | 'tracks' | 'listeners'>('artists');
	let livePaused = $state(false);
	let streamError = $state(false);
	let rotateConfirmOpen = $state(false);

	type LivePlayItem = PageData['discovery']['justPlayed'][number];
	let streamedPlays = $state<LivePlayItem[]>([]);

	let liveFeed = $derived.by(() => {
		const seen: Record<string, boolean> = {};
		const merged: LivePlayItem[] = [];
		for (const item of [...streamedPlays, ...data.discovery.justPlayed]) {
			if (!seen[item.id]) {
				seen[item.id] = true;
				merged.push(item);
			}
		}
		return merged.slice(0, 20);
	});

	$effect(() => {
		if (typeof window === 'undefined' || typeof EventSource === 'undefined' || livePaused) return;
		const es = new EventSource('/api/v1/stream/listens');
		const onListen = (ev: MessageEvent<string>) => {
			if (streamError) {
				streamError = false;
				announcePolite('Live stream reconnected');
			}
			try {
				const payload = JSON.parse(ev.data) as {
					id: string;
					track: string;
					artist: string;
					album: string;
					cover_url: string | null;
					listened_at: string;
					actor: { handle: string; display_name: string; uri: string };
				};
				const isLocal = payload.actor.uri.startsWith(`${data.publicOrigin}/users/`);
				const actorUsername = extractLocalUsername(payload.actor.uri, isLocal);
				streamedPlays = [
					{
						id: payload.id,
						trackName: payload.track,
						artistName: payload.artist,
						albumName: payload.album || '',
						coverUrl: payload.cover_url,
						listenedAt: new Date(payload.listened_at),
						atprotoUri: null,
						actorHandle: payload.actor.handle,
						actorDisplayName: payload.actor.display_name,
						actorAvatarUrl: null,
						actorUri: payload.actor.uri,
						isLocal,
						actorUsername
					},
					...streamedPlays
				].slice(0, 20);
			} catch {
				// Ignore malformed stream events
			}
		};
		const onOpen = () => {
			if (streamError) {
				streamError = false;
				announcePolite('Live stream reconnected');
			}
		};
		const onError = () => {
			if (!streamError) {
				streamError = true;
				announcePolite('Reconnecting to live stream');
			}
		};
		es.addEventListener('listen', onListen);
		es.addEventListener('open', onOpen);
		es.addEventListener('error', onError);
		return () => {
			es.removeEventListener('listen', onListen);
			es.removeEventListener('open', onOpen);
			es.removeEventListener('error', onError);
			es.close();
		};
	});

	function formatTimeAgo(dateVal: Date | string): string {
		const date = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
		const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
		if (diffSec < 60) return 'just now';
		if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
		if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
		return `${Math.floor(diffSec / 86400)}d ago`;
	}

	function extractLocalUsername(uri: string, isLocal: boolean): string | null {
		if (!isLocal) return null;
		const match = uri.match(/\/users\/([^/?#]+)$/);
		return match?.[1] ? decodeURIComponent(match[1]) : null;
	}

	function requestTokenGeneration() {
		if (data.user?.hasScrobbleToken) {
			rotateConfirmOpen = true;
		} else {
			void rotateToken();
		}
	}

	async function rotateToken() {
		rotateConfirmOpen = false;
		generating = true;
		tokenError = null;
		const hadToken = Boolean(data.user?.hasScrobbleToken);
		try {
			const res = await fetch('/api/settings/token', { method: 'POST' });
			if (!res.ok) {
				tokenError = `Failed to generate token (${res.status})`;
				return;
			}
			const body = (await res.json()) as { token: string };
			generatedToken = body.token;
			announcePolite(
				hadToken
					? 'New scrobble token generated. Copy it now before leaving this page.'
					: 'Scrobble token generated. Copy it now before leaving this page.'
			);
			await invalidateAll();
		} catch (err) {
			tokenError = err instanceof Error ? err.message : 'Network error';
		} finally {
			generating = false;
		}
	}

	async function updateVisibility(visibility: string) {
		savingVis = true;
		visError = null;
		try {
			const res = await fetch('/api/settings/visibility', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ visibility })
			});
			if (!res.ok) {
				visError = `Failed to update default scope (${res.status})`;
				return;
			}
			await invalidateAll();
		} catch (err) {
			visError = err instanceof Error ? err.message : 'Network error';
		} finally {
			savingVis = false;
		}
	}

	const chartTabs = [
		{ id: 'artists', label: 'Top artists' },
		{ id: 'tracks', label: 'Top tracks' },
		{ id: 'listeners', label: 'Active listeners' }
	] as const;

	function handleChartTabKeydown(e: KeyboardEvent, index: number) {
		let nextIndex: number;
		if (e.key === 'ArrowRight') nextIndex = (index + 1) % chartTabs.length;
		else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + chartTabs.length) % chartTabs.length;
		else if (e.key === 'Home') nextIndex = 0;
		else if (e.key === 'End') nextIndex = chartTabs.length - 1;
		else return;

		e.preventDefault();
		const next = chartTabs[nextIndex];
		activeChart = next.id;
		document.getElementById(`club-tab-${next.id}`)?.focus();
	}

	let maxArtistPlays = $derived(Math.max(1, data.discovery.topArtists[0]?.playCount ?? 1));
	let maxTrackPlays = $derived(Math.max(1, data.discovery.topTracks[0]?.playCount ?? 1));
	let maxListenerPlays = $derived(Math.max(1, data.discovery.topListeners[0]?.playCount ?? 1));
	let showSetupPanel = $derived(
		Boolean(data.user && (!data.user.hasScrobbleToken || generatedToken))
	);
	let clubPeriodHeading = $derived.by(() => {
		switch (data.period) {
			case 'today':
				return 'Today in the club';
			case 'month':
				return 'Past 30 days in the club';
			case 'all_time':
				return 'All time in the club';
			default:
				return 'This week in the club';
		}
	});
	let emptyPeriodSuffix = $derived.by(() => {
		switch (data.period) {
			case 'today':
				return 'today';
			case 'month':
				return 'in the past 30 days';
			case 'all_time':
				return 'yet';
			default:
				return 'this week';
		}
	});
</script>

<svelte:head>
	<title>FediScrobble · Federated Music Listening Club</title>
	<meta
		name="description"
		content="Federated music scrobbling & live listening club. Track your plays across Mastodon, ListenBrainz, Plex, and Bluesky — zero timeline spam."
	/>
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="FediScrobble" />
	<meta property="og:title" content="FediScrobble · Federated Music Listening Club" />
	<meta
		property="og:description"
		content="Federated music scrobbling & live listening club. Track your plays across Mastodon, ListenBrainz, Plex, and Bluesky — zero timeline spam."
	/>
	<meta property="og:url" content={`${data.publicOrigin}/`} />
	<link rel="canonical" href={`${data.publicOrigin}/`} />
	<meta property="og:image" content={`${data.publicOrigin}/og-card.png`} />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta
		property="og:image:alt"
		content="FediScrobble — Federated music scrobbling & live listening club"
	/>
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content="FediScrobble · Federated Music Listening Club" />
	<meta
		name="twitter:description"
		content="Federated music scrobbling & live listening club. Track your plays across Mastodon, ListenBrainz, Plex, and Bluesky — zero timeline spam."
	/>
	<meta name="twitter:image" content={`${data.publicOrigin}/og-card.png`} />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	{#if data.user}
		<section class="fs-panel-warm mb-10 p-5 sm:p-6">
			<div
				class="flex flex-col gap-4 {showSetupPanel
					? 'lg:flex-row lg:items-center lg:justify-between'
					: 'sm:flex-row sm:items-center sm:justify-between'} sm:gap-5"
			>
				<div class="flex min-w-0 items-center gap-3.5 sm:gap-4">
					{#if data.user.avatarUrl}
						<img
							src={data.user.avatarUrl}
							alt=""
							class="h-12 w-12 shrink-0 rounded-full object-cover ring-2 ring-[var(--fs-accent)]/35 sm:h-14 sm:w-14"
						/>
					{:else}
						<div
							aria-hidden="true"
							class="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/20 text-lg font-bold text-[var(--fs-accent)] sm:h-14 sm:w-14 sm:text-xl"
						>
							{data.user.username.slice(0, 1).toUpperCase()}
						</div>
					{/if}
					<div class="min-w-0 flex-1">
						<h1
							class="text-[clamp(1.375rem,1.05rem+1.4vw,2rem)] leading-[1.15] font-bold tracking-[-0.025em] [text-wrap:balance] break-words text-[var(--fs-ink)]"
						>
							Welcome back, {data.user.displayName || data.user.username}
						</h1>
						<p
							class="fs-meta mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[var(--fs-muted)]"
						>
							<span class="min-w-0 font-medium [overflow-wrap:anywhere] text-[var(--fs-accent)]">
								{data.user.handle}
							</span>
							<span class="min-w-0 [overflow-wrap:anywhere]">via {data.user.instanceDomain}</span>
						</p>
					</div>
				</div>

				{#if showSetupPanel}
					<div
						class="flex w-full min-w-0 flex-wrap items-center gap-2.5 border-t border-[var(--fs-line)]/60 pt-4 sm:gap-3 lg:w-auto lg:border-t-0 lg:pt-0"
					>
						<label for="default-vis" class="fs-meta font-medium text-[var(--fs-muted)]">
							Default play scope
						</label>
						<select
							id="default-vis"
							disabled={savingVis}
							value={data.user.defaultVisibility}
							onchange={(e) => updateVisibility(e.currentTarget.value)}
							class="fs-input fs-meta w-full max-w-full min-w-0 py-1.5 sm:w-auto"
						>
							<option value="public">Public (club charts &amp; relay)</option>
							<option value="unlisted">
								Unlisted (profile, friends &amp; pills — hidden from Club)
							</option>
							<option value="followers">Followers only (private · approval required)</option>
						</select>
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a
							href={`${resolve('/users/[identifier]', { identifier: data.user.username })}?log=1`}
							class="fs-btn-primary shrink-0"
						>
							Log a spin
						</a>
						<a href={`${resolve('/settings')}?tab=privacy`} class="fs-btn-ghost shrink-0">
							Settings
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
				{:else}
					<div
						class="grid grid-cols-2 gap-2.5 border-t border-[var(--fs-line)]/60 pt-4 sm:flex sm:shrink-0 sm:items-center sm:border-t-0 sm:pt-0"
					>
						<a
							href={resolve('/users/[identifier]', { identifier: data.user.username })}
							class="fs-btn-primary min-h-10 shrink-0 px-3.5 py-2 text-[0.8125rem] leading-[1.4]"
						>
							View profile
						</a>
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a
							href={`${resolve('/settings')}?tab=privacy`}
							class="fs-btn-ghost min-h-10 shrink-0 px-3.5 py-2"
						>
							Settings
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
				{/if}
			</div>
			{#if showSetupPanel}
				<StatusBanner message={visError} tone="error" class="mt-3" />

				<div
					class="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--fs-line)] pt-5"
				>
					<div class="max-w-2xl min-w-0">
						<h2 class="fs-body font-semibold text-[var(--fs-ink)]">Connect your music players</h2>
						<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
							Use the
							<a
								href="https://github.com/jcrabapple/fediscrobble-android"
								target="_blank"
								rel="noopener noreferrer"
								class="fs-link"
							>
								FediScrobble Android app
							</a>
							with 1-tap sign-in, or point Pano Scrobbler, Web Scrobbler, Navidrome, multi-scrobbler,
							or Plex at
							<code class="font-mono break-all text-[var(--fs-ink)]">{data.publicOrigin}</code> with your
							personal ListenBrainz token.
						</p>
					</div>

					<div class="flex flex-wrap items-center gap-2.5">
						<a href={resolve('/apps')} class="fs-btn-ghost">Apps &amp; extensions</a>
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a href={`${resolve('/settings')}?tab=bridges`} class="fs-btn-ghost">Streaming sync</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
						<CopyButton
							text={data.publicOrigin}
							label="Copy server URL"
							copiedLabel="Copied server URL"
							successAnnouncement="Copied server URL"
						/>
						<button
							type="button"
							onclick={requestTokenGeneration}
							disabled={generating}
							class="fs-btn-primary"
						>
							{generating
								? 'Generating...'
								: data.user.hasScrobbleToken
									? 'Rotate scrobble token'
									: 'Generate scrobble token'}
						</button>
					</div>
				</div>

				<StatusBanner message={tokenError} tone="error" class="mt-3" />

				{#if generatedToken}
					{@const plexWebhookUrl = `${data.publicOrigin}/api/webhooks/plex?token=${generatedToken}`}
					<div class="mt-5 border-t border-[var(--fs-line)] pt-4">
						<div class="flex flex-wrap items-center justify-between gap-3">
							<p class="fs-meta text-[var(--fs-muted)]">
								Save this scrobble token now. For security it is only displayed once:
							</p>
							<CopyButton
								text={generatedToken}
								label="Copy token"
								copiedLabel="Copied token!"
								successAnnouncement="Copied scrobble token"
							/>
						</div>
						<code
							class="fs-meta mt-2 block rounded-lg bg-[#090c11] px-3.5 py-2.5 font-mono break-all text-[var(--fs-accent)]"
						>
							{generatedToken}
						</code>
						<div class="fs-meta mt-3 grid grid-cols-1 gap-2 text-[var(--fs-muted)] sm:grid-cols-2">
							<p class="min-w-0 break-all">
								ListenBrainz API URL:
								<code class="font-mono text-[var(--fs-ink)]">{data.publicOrigin}</code>
							</p>
							<div class="flex min-w-0 flex-wrap items-start justify-between gap-2">
								<p class="min-w-0 break-all">
									Plex webhook:
									<code class="font-mono text-[var(--fs-ink)]">{plexWebhookUrl}</code>
								</p>
								<CopyButton
									text={plexWebhookUrl}
									label="Copy webhook URL"
									copiedLabel="Copied webhook URL!"
									successAnnouncement="Copied Plex webhook URL"
									class="fs-btn-ghost shrink-0"
								/>
							</div>
						</div>
					</div>
				{/if}
			{/if}
		</section>
	{:else}
		<section id="join" class="fs-panel-warm relative mb-10 overflow-hidden p-6 sm:p-8">
			<div class="flex items-center justify-between gap-8">
				<div class="max-w-2xl min-w-0">
					<h1 class="fs-display">Share what you spin across the Fediverse</h1>
					<p class="fs-body mt-3 max-w-[60ch] text-[var(--fs-muted)]">
						Scrobble with the
						<a
							href="https://github.com/jcrabapple/fediscrobble-android"
							target="_blank"
							rel="noopener noreferrer"
							class="fs-link"
						>
							FediScrobble Android app
						</a>
						or third-party apps like Pano Scrobbler, Web Scrobbler, Navidrome, and Plex using your existing
						Mastodon, GoToSocial, or Sharkey handle. Compare crates with friends and light up live listening
						pills on your posts.
					</p>

					{#if authError}
						<p
							id="fediverse-handle-error"
							role="alert"
							class="fs-meta mt-4 max-w-xl rounded-lg border border-[var(--fs-danger)]/40 bg-[var(--fs-danger)]/10 px-3.5 py-2.5 text-[var(--fs-danger)]"
						>
							{authError}
						</p>
					{/if}

					<form
						method="POST"
						action="?/login"
						use:enhance={() => {
							signingIn = true;
							hasSubmittedLogin = true;
							return async ({ result, update }) => {
								if (result.type !== 'redirect') {
									signingIn = false;
								}
								await update({ reset: false });
							};
						}}
						class="mt-6 flex max-w-xl flex-col gap-3 sm:flex-row sm:items-end"
					>
						<FormField id="fediverse-handle" label="Your Fediverse handle" class="flex-1">
							<input
								id="fediverse-handle"
								type="text"
								name="handle"
								required
								autocomplete="username"
								value={handleValue}
								aria-invalid={authError ? 'true' : undefined}
								aria-describedby={authError ? 'fediverse-handle-error' : undefined}
								placeholder="@you@mastodon.social"
								class="fs-input w-full"
							/>
						</FormField>
						<button
							type="submit"
							disabled={signingIn}
							aria-busy={signingIn}
							class="fs-btn-primary shrink-0"
						>
							{signingIn ? 'Connecting…' : 'Sign in with Fediverse'}
						</button>
					</form>
				</div>

				<!-- Tactile vinyl sleeve + spinning disc focal accent on desktop -->
				<div class="relative mr-6 hidden shrink-0 items-center lg:flex" aria-hidden="true">
					<div class="relative z-10 h-36 w-36">
						<AlbumArt
							src={data.discovery.topAlbums[0]?.coverUrl ?? liveFeed[0]?.coverUrl ?? null}
							alt=""
							seed={data.discovery.topAlbums[0]?.artistName ?? 'FediScrobble'}
							sizeClass="h-36 w-36"
							roundedClass="rounded-xl"
						/>
					</div>
					<svg viewBox="0 0 120 120" class="fs-vinyl-spin -ml-14 h-32 w-32 drop-shadow-xl">
						<circle cx="60" cy="60" r="57" fill="#090c11" stroke="#283448" stroke-width="2" />
						<circle cx="60" cy="60" r="46" fill="none" stroke="#182130" stroke-width="1.5" />
						<circle cx="60" cy="60" r="36" fill="none" stroke="#182130" stroke-width="1.5" />
						<path
							d="M 28 45 A 36 36 0 0 1 45 28"
							fill="none"
							stroke="#2ee5b5"
							stroke-opacity="0.4"
							stroke-width="2.5"
							stroke-linecap="round"
						/>
						<circle cx="60" cy="60" r="20" fill="#2ee5b5" />
						<circle cx="60" cy="60" r="13" fill="#ff8a5b" fill-opacity="0.45" />
						<circle cx="60" cy="60" r="5" fill="#090c11" />
					</svg>
				</div>
			</div>
		</section>
	{/if}

	<div class="grid grid-cols-1 gap-10 lg:grid-cols-12">
		<!-- Left Column: Live Just Played Stream -->
		<section class="min-w-0 lg:col-span-5">
			<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
				<div>
					<div class="flex flex-wrap items-baseline gap-3">
						<h2 class="fs-h2">Just played</h2>
						<a href={resolve('/listens')} class="fs-meta fs-link">
							View all listens <span aria-hidden="true">→</span>
						</a>
					</div>
					<p class="fs-meta text-[var(--fs-muted)]">
						{#if livePaused}
							Live stream paused
						{:else if streamError}
							Reconnecting to live stream…
						{:else}
							Real-time public spins
						{/if}
					</p>
				</div>
				<ToggleButton
					label="Pause live"
					pressed={livePaused}
					onclick={() => {
						livePaused = !livePaused;
						if (livePaused) {
							streamError = false;
							announcePolite('Live stream paused');
						} else {
							announcePolite('Live stream resumed');
						}
					}}
					class="fs-btn-ghost px-3 py-1 text-xs"
				/>
			</div>

			{#if liveFeed.length === 0}
				<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">
					{#if data.user?.isAdmin}
						No public spins yet. Connect a music player in
						<a href={resolve('/settings')} class="fs-link"> Settings </a>, or subscribe this server
						to a Music Relay in
						<a href={resolve('/friends')} class="fs-link"> Friends </a>
						to get the turntable moving.
					{:else if data.user}
						No public spins yet. Connect a music player in
						<a href={resolve('/settings')} class="fs-link"> Settings </a>
						to start scrobbling and get the turntable moving.
					{:else}
						No public spins yet. Sign in and connect a music player to get the turntable moving.
					{/if}
				</div>
			{:else}
				<ul class="fs-panel divide-y divide-[var(--fs-line)]">
					{#each liveFeed as play (play.id)}
						{@const localUser = extractLocalUsername(play.actorUri, play.isLocal)}
						<li class="flex items-start gap-3.5 px-4 py-3.5">
							<AlbumArt
								src={play.coverUrl}
								alt=""
								seed={`${play.artistName}:${play.albumName || play.trackName}`}
								sizeClass="h-12 w-12"
							/>
							<div class="min-w-0 flex-1">
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<p class="fs-body font-semibold [overflow-wrap:anywhere] text-[var(--fs-ink)]">
									<a
										href={trackHref(play.artistName, play.trackName)}
										class="fs-link text-[var(--fs-ink)]"
									>
										{play.trackName}
									</a>
								</p>
								<p class="fs-meta [overflow-wrap:anywhere] text-[var(--fs-muted)]">
									<a href={artistHref(play.artistName)} class="fs-link-muted">
										{play.artistName}
									</a>
									{#if play.albumName}
										<span aria-hidden="true"> · </span>
										<a href={albumHref(play.artistName, play.albumName)} class="fs-link-muted">
											{play.albumName}
										</a>
									{/if}
								</p>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								<div class="mt-0.5 flex items-baseline justify-between gap-x-3">
									{#if localUser}
										<a
											href={resolve('/users/[identifier]', { identifier: localUser })}
											class="fs-meta fs-link min-w-0 truncate"
										>
											{play.actorDisplayName || play.actorHandle}
										</a>
									{:else}
										<p class="fs-meta min-w-0 truncate text-[var(--fs-accent)]">
											{play.actorDisplayName || play.actorHandle}
										</p>
									{/if}
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a
										href={listenPermalinkHref({
											id: play.id,
											username: play.actorUsername ?? localUser,
											actorHandle: play.actorHandle,
											actorUri: play.actorUri,
											isLocal: play.isLocal,
											atprotoUri: play.atprotoUri
										})}
										title={formatUtcTimestamp(play.listenedAt)}
										class="fs-meta fs-link-muted fs-tabular shrink-0"
									>
										<time datetime={formatUtcTimestamp(play.listenedAt)}>
											{formatTimeAgo(play.listenedAt)}
										</time>
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								</div>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<!-- Right Column: Club Charts & Members -->
		<section class="min-w-0 space-y-10 lg:col-span-7">
			<div>
				<div class="mb-4 flex flex-wrap items-baseline justify-between gap-2">
					<h2 class="fs-h2">{clubPeriodHeading}</h2>
					<p class="fs-meta fs-tabular text-[var(--fs-muted)]">
						<span class="font-semibold text-[var(--fs-accent)]">
							{data.discovery.weeklySummary.totalListens}
						</span>
						spins from
						<span class="font-semibold text-[var(--fs-ink)]">
							{data.discovery.weeklySummary.totalListeners}
						</span>
						{data.discovery.weeklySummary.totalListeners === 1 ? 'listener' : 'listeners'}
					</p>
				</div>

				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<nav
					aria-label="Club leaderboard period"
					class="mb-5 flex flex-wrap items-center gap-1 border-b border-[var(--fs-line)]"
				>
					{#each LEADERBOARD_PERIODS as p (p.value)}
						<a
							href={p.value === 'week' ? resolve('/') : `/?period=${p.value}`}
							aria-current={data.period === p.value ? 'page' : undefined}
							class="fs-tab"
						>
							{p.label}
						</a>
					{/each}
				</nav>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->

				{#if data.discovery.topAlbums.length > 0}
					<div class="mb-6 grid grid-cols-2 gap-3.5 sm:grid-cols-3">
						{#each data.discovery.topAlbums as album (album.releaseId)}
							<div class="group flex min-w-0 flex-col">
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={albumHref(album.artistName, album.albumName)}
									class="flex min-w-0 flex-col"
								>
									<AlbumArt
										src={album.coverUrl}
										alt=""
										seed={`${album.artistName}:${album.albumName}`}
										sizeClass="aspect-square w-full"
										roundedClass="rounded-xl"
									/>
									<span class="fs-body fs-link mt-2 truncate font-semibold text-[var(--fs-ink)]">
										{album.albumName}
									</span>
								</a>
								<div
									class="fs-meta flex items-baseline justify-between gap-2 text-[var(--fs-muted)]"
								>
									<a href={artistHref(album.artistName)} class="fs-link-muted truncate">
										{album.artistName}
									</a>
									<span class="fs-tabular shrink-0">{album.playCount}</span>
								</div>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</div>
						{/each}
					</div>
				{/if}

				<div class="fs-panel overflow-hidden">
					<div role="tablist" aria-label="Weekly club rankings" class="fs-tablist px-4 pt-1">
						{#each chartTabs as tab, idx (tab.id)}
							<button
								type="button"
								role="tab"
								id={`club-tab-${tab.id}`}
								aria-controls={`club-panel-${tab.id}`}
								aria-selected={activeChart === tab.id}
								tabindex={activeChart === tab.id ? 0 : -1}
								onclick={() => {
									activeChart = tab.id;
								}}
								onkeydown={(e) => handleChartTabKeydown(e, idx)}
								class="fs-tab"
							>
								{tab.label}
							</button>
						{/each}
					</div>

					<div
						id="club-panel-artists"
						role="tabpanel"
						aria-labelledby="club-tab-artists"
						tabindex="0"
						hidden={activeChart !== 'artists'}
					>
						<div class="p-4">
							{#if data.discovery.topArtists.length === 0}
								<p class="fs-body text-[var(--fs-muted)]">
									No artist plays recorded {emptyPeriodSuffix}.
								</p>
							{:else}
								<ol class="divide-y divide-[var(--fs-line)]">
									{#each data.discovery.topArtists as artist, idx (artist.artistName)}
										{@const pct = Math.max(
											8,
											Math.round((artist.playCount / maxArtistPlays) * 100)
										)}
										<li class="py-2.5 first:pt-0 last:pb-0">
											<div class="fs-body flex items-center justify-between gap-3">
												<span class="flex min-w-0 items-baseline font-medium text-[var(--fs-ink)]">
													<span
														class="fs-tabular mr-2.5 inline-block w-5 shrink-0 text-[var(--fs-muted)]"
													>
														{idx + 1}.
													</span>
													<!-- eslint-disable svelte/no-navigation-without-resolve -->
													<a
														href={artistHref(artist.artistName)}
														class="fs-link truncate text-[var(--fs-ink)]"
													>
														{artist.artistName}
													</a>
													<!-- eslint-enable svelte/no-navigation-without-resolve -->
												</span>
												<span
													class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-accent)]"
												>
													{artist.playCount}
													{artist.playCount === 1 ? 'spin' : 'spins'}
												</span>
											</div>
											<div class="mt-1.5 ml-7 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
												<div
													class="h-full rounded-full bg-[var(--fs-accent)]/75"
													style={`width: ${pct}%`}
												></div>
											</div>
										</li>
									{/each}
								</ol>
							{/if}
						</div>
					</div>

					<div
						id="club-panel-tracks"
						role="tabpanel"
						aria-labelledby="club-tab-tracks"
						tabindex="0"
						hidden={activeChart !== 'tracks'}
					>
						<div class="p-4">
							{#if data.discovery.topTracks.length === 0}
								<p class="fs-body text-[var(--fs-muted)]">
									No track plays recorded {emptyPeriodSuffix}.
								</p>
							{:else}
								<ol class="divide-y divide-[var(--fs-line)]">
									{#each data.discovery.topTracks as track, idx (`${track.artistName}::${track.trackName}`)}
										{@const pct = Math.max(8, Math.round((track.playCount / maxTrackPlays) * 100))}
										<li class="py-2.5 first:pt-0 last:pb-0">
											<div class="flex items-baseline justify-between gap-3">
												<div class="min-w-0">
													<!-- eslint-disable svelte/no-navigation-without-resolve -->
													<p
														class="fs-body flex items-baseline truncate font-medium text-[var(--fs-ink)]"
													>
														<span
															class="fs-tabular mr-2.5 inline-block w-5 shrink-0 text-[var(--fs-muted)]"
														>
															{idx + 1}.
														</span>
														<a
															href={trackHref(track.artistName, track.trackName)}
															class="fs-link truncate text-[var(--fs-ink)]"
														>
															{track.trackName}
														</a>
													</p>
													<p class="fs-meta ml-7 truncate text-[var(--fs-muted)]">
														<a href={artistHref(track.artistName)} class="fs-link-muted">
															{track.artistName}
														</a>
													</p>
													<!-- eslint-enable svelte/no-navigation-without-resolve -->
												</div>
												<span
													class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-accent)]"
												>
													{track.playCount}
													{track.playCount === 1 ? 'spin' : 'spins'}
												</span>
											</div>
											<div class="mt-1.5 ml-7 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
												<div
													class="h-full rounded-full bg-[var(--fs-warm)]/80"
													style={`width: ${pct}%`}
												></div>
											</div>
										</li>
									{/each}
								</ol>
							{/if}
						</div>
					</div>

					<div
						id="club-panel-listeners"
						role="tabpanel"
						aria-labelledby="club-tab-listeners"
						tabindex="0"
						hidden={activeChart !== 'listeners'}
					>
						<div class="p-4">
							{#if data.discovery.topListeners.length === 0}
								<p class="fs-body text-[var(--fs-muted)]">
									No active listeners {emptyPeriodSuffix}.
								</p>
							{:else}
								<ol class="divide-y divide-[var(--fs-line)]">
									{#each data.discovery.topListeners as item, idx (item.actorId)}
										{@const pct = Math.max(
											8,
											Math.round((item.playCount / maxListenerPlays) * 100)
										)}
										{@const localUser = extractLocalUsername(item.uri, item.isLocal)}
										<li class="py-2.5 first:pt-0 last:pb-0">
											<div class="flex items-center justify-between gap-3">
												<div class="flex min-w-0 items-center gap-2.5">
													<span class="fs-body fs-tabular w-5 shrink-0 text-[var(--fs-muted)]">
														{idx + 1}.
													</span>
													{#if item.avatarUrl}
														<img
															src={item.avatarUrl}
															alt=""
															class="h-7 w-7 shrink-0 rounded-full object-cover"
														/>
													{/if}
													{#if localUser}
														<a
															href={resolve('/users/[identifier]', { identifier: localUser })}
															class="fs-body fs-link truncate"
														>
															{item.displayName || item.handle}
														</a>
													{:else}
														<span class="fs-body truncate font-medium text-[var(--fs-ink)]">
															{item.displayName || item.handle}
														</span>
													{/if}
												</div>
												<span
													class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-accent)]"
												>
													{item.playCount}
													{item.playCount === 1 ? 'spin' : 'spins'}
												</span>
											</div>
											<div class="mt-1.5 ml-7 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
												<div
													class="h-full rounded-full bg-[var(--fs-accent)]/75"
													style={`width: ${pct}%`}
												></div>
											</div>
										</li>
									{/each}
								</ol>
							{/if}
						</div>
					</div>
				</div>
			</div>

			<div>
				<div class="mb-4 flex items-baseline justify-between gap-2">
					<h2 class="fs-h2">Listeners on this node</h2>
					<p class="fs-meta text-[var(--fs-muted)]">
						{data.recentUsers.length}
						{data.recentUsers.length === 1 ? 'member' : 'members'}
					</p>
				</div>

				{#if data.recentUsers.length === 0}
					<p class="fs-body text-[var(--fs-muted)]">No local listeners connected yet.</p>
				{:else}
					<ul
						class="fs-panel divide-y divide-[var(--fs-line)] sm:grid sm:grid-cols-2 sm:divide-y-0"
					>
						{#each data.recentUsers as listener (listener.username)}
							<li
								class="min-w-0 border-b border-[var(--fs-line)] last:border-b-0 sm:odd:border-r sm:[&:nth-last-child(-n+2)]:border-b-0"
							>
								<a
									href={resolve('/users/[identifier]', { identifier: listener.username })}
									class="flex items-center gap-3.5 px-4 py-3.5 transition-colors duration-150 hover:bg-[var(--fs-surface-raised)]"
								>
									{#if listener.avatarUrl}
										<img
											src={listener.avatarUrl}
											alt=""
											class="h-10 w-10 shrink-0 rounded-full object-cover"
										/>
									{:else}
										<div
											aria-hidden="true"
											class="fs-body flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/18 font-bold text-[var(--fs-accent)]"
										>
											{listener.username.slice(0, 1).toUpperCase()}
										</div>
									{/if}
									<div class="min-w-0">
										<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
											{listener.displayName || listener.username}
										</p>
										<p class="fs-meta truncate text-[var(--fs-muted)]">{listener.handle}</p>
									</div>
								</a>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</section>
	</div>
</main>

{#if showSetupPanel}
	<ConfirmDialog
		open={rotateConfirmOpen}
		title="Rotate scrobble token?"
		body="Generating a new token immediately invalidates your current ListenBrainz, Audioscrobbler, and Plex webhook token. Update your music players afterward."
		confirmLabel="Rotate token"
		titleId="home-rotate-title"
		confirmClass="fs-btn-primary"
		oncancel={() => {
			rotateConfirmOpen = false;
		}}
		onconfirm={rotateToken}
	/>
{/if}
