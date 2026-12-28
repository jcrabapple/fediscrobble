<script lang="ts">
	import { resolve } from '$app/paths';
	import { announcePolite } from '#lib/announcer.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import {
		albumHref,
		artistHref,
		extractLocalUsernameFromUri,
		formatRelativeTime,
		formatUtcTimestamp,
		listenPermalinkHref,
		trackHref
	} from '#lib/entity-urls';
	import { formatScrobbleSource } from '#lib/format-source';
	import type { GlobalListenItem } from '#lib/server/entities';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let livePaused = $state(false);
	let streamState = $state<'live' | 'reconnecting' | 'offline'>('live');
	let reconnectToken = $state(0);
	let streamedPlays = $state<GlobalListenItem[]>([]);
	let bufferedPlays = $state<GlobalListenItem[]>([]);

	let filterKey = $derived(
		`${data.filters.actor}|${data.filters.q}|${data.page.pagination.is_cursor_active}`
	);
	let lastFilterKey = $state('');
	$effect(() => {
		if (filterKey !== lastFilterKey) {
			lastFilterKey = filterKey;
			streamedPlays = [];
			bufferedPlays = [];
		}
	});

	function matchesActiveFilters(item: GlobalListenItem): boolean {
		if (data.filters.actor) {
			const needle = data.filters.actor.trim().toLowerCase().replace(/^@/, '');
			const handleClean = item.actor.handle.toLowerCase().replace(/^@/, '');
			const usernameClean = (item.actor.username ?? '').toLowerCase();
			if (!handleClean.startsWith(needle) && usernameClean !== needle && handleClean !== needle) {
				return false;
			}
		}
		if (data.filters.q) {
			const qLower = data.filters.q.trim().toLowerCase();
			const haystack = `${item.track} ${item.artist} ${item.album}`.toLowerCase();
			if (!haystack.includes(qLower)) return false;
		}
		return true;
	}

	let liveEnabled = $derived(!data.page.pagination.is_cursor_active);

	$effect(() => {
		if (typeof window === 'undefined' || typeof EventSource === 'undefined' || !liveEnabled) {
			return;
		}
		void reconnectToken;

		const es = new EventSource('/api/v1/stream/listens');

		const onListen = (ev: MessageEvent<string>) => {
			if (streamState !== 'live') {
				streamState = 'live';
				announcePolite('Live listen stream connected.');
			}
			try {
				const payload = JSON.parse(ev.data) as {
					id: string;
					track: string;
					artist: string;
					album: string;
					cover_url: string | null;
					listened_at: string;
					source?: string;
					actor: { handle: string; display_name: string; uri: string };
				};
				const isLocal = payload.actor.uri.startsWith(`${data.publicOrigin}/users/`);
				const username = extractLocalUsernameFromUri(payload.actor.uri, isLocal);
				const item: GlobalListenItem = {
					id: payload.id,
					track: payload.track,
					artist: payload.artist,
					album: payload.album || '',
					cover_url: payload.cover_url,
					listened_at: payload.listened_at,
					source: payload.source || 'listenbrainz',
					permalink_url: `${data.publicOrigin}${listenPermalinkHref({
						id: payload.id,
						username,
						actorHandle: payload.actor.handle,
						actorUri: payload.actor.uri,
						isLocal
					})}`,
					actor: {
						handle: payload.actor.handle,
						username,
						display_name: payload.actor.display_name || payload.actor.handle,
						avatar_url: null,
						uri: payload.actor.uri,
						is_local: isLocal
					}
				};
				if (!matchesActiveFilters(item)) return;

				if (livePaused) {
					if (
						!bufferedPlays.some((p) => p.id === item.id) &&
						!streamedPlays.some((p) => p.id === item.id) &&
						!data.page.items.some((p) => p.id === item.id)
					) {
						bufferedPlays = [item, ...bufferedPlays].slice(0, 100);
					}
				} else if (
					!streamedPlays.some((p) => p.id === item.id) &&
					!data.page.items.some((p) => p.id === item.id)
				) {
					streamedPlays = [item, ...streamedPlays].slice(0, 50);
				}
			} catch {
				// Ignore malformed stream payload
			}
		};

		const onOpen = () => {
			if (streamState !== 'live') {
				streamState = 'live';
				announcePolite('Live listen stream connected.');
			}
		};

		const onError = () => {
			if (es.readyState === EventSource.CLOSED) {
				streamState = 'offline';
				announcePolite('Live listen stream disconnected.');
			} else if (streamState !== 'reconnecting') {
				streamState = 'reconnecting';
				announcePolite('Reconnecting to live updates.');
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

	let feedItems = $derived.by(() => {
		const seen: Record<string, boolean> = {};
		const merged: GlobalListenItem[] = [];
		for (const item of [...streamedPlays, ...data.page.items]) {
			if (!seen[item.id]) {
				seen[item.id] = true;
				merged.push(item);
			}
		}
		return merged;
	});

	function toggleLive() {
		if (livePaused) {
			const count = bufferedPlays.length;
			if (count > 0) {
				const merged = [...bufferedPlays, ...streamedPlays];
				const seen: Record<string, boolean> = {};
				streamedPlays = merged.filter((p) => {
					if (seen[p.id]) return false;
					seen[p.id] = true;
					return true;
				});
				bufferedPlays = [];
				announcePolite(`${count} new ${count === 1 ? 'play' : 'plays'} added.`);
			} else {
				announcePolite('Live updates resumed.');
			}
			livePaused = false;
		} else {
			livePaused = true;
			announcePolite('Live updates paused.');
		}
	}

	function buildCursorHref(params: { maxTs?: number | null; minTs?: number | null }): string {
		const parts: string[] = [];
		if (data.filters.actor) parts.push(`actor=${encodeURIComponent(data.filters.actor)}`);
		if (data.filters.q) parts.push(`q=${encodeURIComponent(data.filters.q)}`);
		if (params.maxTs) parts.push(`max_ts=${params.maxTs}`);
		if (params.minTs) parts.push(`min_ts=${params.minTs}`);
		return parts.length > 0 ? `/listens?${parts.join('&')}` : '/listens';
	}
</script>

<svelte:head>
	<title>Listens · FediScrobble</title>
	<meta
		name="description"
		content="Public plays from this FediScrobble node and its subscribed music relays."
	/>
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-8">
		<div class="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
			<div>
				<h1 class="fs-display">Listens</h1>
				<p class="fs-body mt-2 max-w-[60ch] text-[var(--fs-muted)]">
					Public plays from this node and its subscribed music relays.
				</p>
			</div>

			{#if liveEnabled}
				<div class="flex flex-wrap items-center gap-3">
					<div class="flex items-center gap-2">
						<span
							aria-hidden="true"
							class="inline-block h-2.5 w-2.5 rounded-full {livePaused
								? 'bg-[var(--fs-gold)]'
								: streamState === 'live'
									? 'bg-[var(--fs-accent)]'
									: 'bg-[var(--fs-warm)]'}"
						></span>
						<span class="fs-meta fs-tabular font-medium text-[var(--fs-muted)]">
							{#if livePaused}
								{#if bufferedPlays.length > 0}
									Paused - {bufferedPlays.length} new
									{bufferedPlays.length === 1 ? 'play' : 'plays'} waiting
								{:else}
									Paused
								{/if}
							{:else if streamState === 'reconnecting'}
								Reconnecting to live updates. Loaded listens are still available.
							{:else if streamState === 'offline'}
								Offline
							{:else}
								Live
							{/if}
						</span>
					</div>

					<button
						type="button"
						aria-pressed={livePaused}
						onclick={toggleLive}
						class="fs-btn-ghost min-h-11 gap-2"
					>
						<span aria-hidden="true">{livePaused ? '▶' : '❚❚'}</span>
						<span>{livePaused ? 'Resume live' : 'Pause live'}</span>
					</button>

					{#if streamState === 'offline'}
						<button
							type="button"
							onclick={() => {
								streamState = 'reconnecting';
								reconnectToken += 1;
							}}
							class="fs-btn-ghost min-h-11"
						>
							Retry live connection
						</button>
					{/if}
				</div>
			{/if}
		</div>

		<form
			method="GET"
			action="/listens"
			aria-label="Filter public listens"
			class="mt-6 grid items-end gap-3 border-t border-[var(--fs-line)] pt-5 sm:grid-cols-12"
		>
			<FormField id="listens-actor" label="Listener" class="sm:col-span-4">
				<input
					id="listens-actor"
					type="text"
					name="actor"
					value={data.filters.actor}
					maxlength="200"
					placeholder="username or @user@server"
					class="fs-input w-full"
				/>
			</FormField>
			<FormField id="listens-query" label="Search" class="sm:col-span-5">
				<input
					id="listens-query"
					type="search"
					name="q"
					value={data.filters.q}
					maxlength="100"
					placeholder="Track, artist, or album"
					class="fs-input w-full"
				/>
			</FormField>
			<div class="flex items-center gap-2.5 sm:col-span-3">
				<button type="submit" class="fs-btn-primary min-h-11 flex-1">Apply filters</button>
				{#if data.filters.hasActiveFilters}
					<a href={resolve('/listens')} class="fs-meta fs-link shrink-0 px-2 py-2">
						Clear filters
					</a>
				{/if}
			</div>
		</form>

		{#if data.filters.hasActiveFilters}
			<div class="mt-3 flex flex-wrap items-center gap-2" aria-label="Active filters">
				{#if data.filters.actor}
					<span
						class="fs-meta inline-flex items-center gap-1.5 rounded-full border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] px-3 py-1 text-[var(--fs-ink)]"
					>
						Listener: {data.filters.actor}
					</span>
				{/if}
				{#if data.filters.q}
					<span
						class="fs-meta inline-flex items-center gap-1.5 rounded-full border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] px-3 py-1 text-[var(--fs-ink)]"
					>
						Search: “{data.filters.q}”
					</span>
				{/if}
			</div>
		{/if}
	</section>

	<section class="mt-8" aria-label="Public listens feed">
		{#if feedItems.length === 0}
			<div class="fs-panel p-6 sm:p-8">
				{#if data.filters.hasActiveFilters}
					<p class="fs-body text-[var(--fs-muted)]">
						No public listens match these filters. Clear filters or try a different artist, track,
						album, or listener.
					</p>
					<a href={resolve('/listens')} class="fs-meta fs-link mt-3 inline-block">
						Clear filters
					</a>
				{:else}
					<p class="fs-body text-[var(--fs-muted)]">
						No public listens recorded yet.
						{#if data.isSignedIn}
							<a href={resolve('/settings')} class="fs-link">Connect a player</a> in Settings to start
							scrobbling.
						{:else}
							<a href={resolve('/')} class="fs-link">Sign in</a> and connect a player to start scrobbling.
						{/if}
					</p>
				{/if}
			</div>
		{:else}
			<ul class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each feedItems as item (item.id)}
					<li
						class="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
					>
						<div class="flex min-w-0 items-center gap-3.5">
							<AlbumArt
								src={item.cover_url}
								alt=""
								seed={`${item.artist}:${item.album || item.track}`}
								sizeClass="h-12 w-12"
							/>
							<div class="min-w-0 flex-1">
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
									<a href={trackHref(item.artist, item.track)} class="fs-link text-[var(--fs-ink)]">
										{item.track}
									</a>
								</p>
								<p class="fs-meta truncate text-[var(--fs-muted)]">
									<a href={artistHref(item.artist)} class="fs-link-muted">
										{item.artist}
									</a>
									{#if item.album}
										<span> · </span>
										<a href={albumHref(item.artist, item.album)} class="fs-link-muted">
											{item.album}
										</a>
									{/if}
								</p>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								<p class="fs-meta truncate text-[var(--fs-muted)]">
									{#if item.actor.username}
										<a
											href={resolve('/users/[identifier]', { identifier: item.actor.username })}
											class="fs-link"
										>
											{item.actor.display_name}
										</a>
									{:else}
										<span class="text-[var(--fs-accent)]">{item.actor.display_name}</span>
									{/if}
									<span class="ml-1.5">· {formatScrobbleSource(item.source)}</span>
								</p>
							</div>
						</div>

						<div class="pl-[3.875rem] sm:shrink-0 sm:pl-0 sm:text-right">
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={listenPermalinkHref({
									id: item.id,
									username: item.actor.username,
									actorHandle: item.actor.handle,
									actorUri: item.actor.uri,
									isLocal: item.actor.is_local
								})}
								title={formatUtcTimestamp(item.listened_at)}
								class="fs-meta fs-link-muted fs-tabular"
							>
								<time datetime={item.listened_at}>
									{formatRelativeTime(item.listened_at)}
								</time>
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						</div>
					</li>
				{/each}
			</ul>
		{/if}

		{#if data.page.pagination.has_older || data.page.pagination.has_newer || data.page.pagination.is_cursor_active}
			<nav
				aria-label="Listens pagination"
				class="mt-5 flex flex-wrap items-center justify-between gap-3"
			>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<div class="flex items-center gap-3">
					{#if data.page.pagination.has_newer && data.page.pagination.newer_cursor !== null}
						<a
							href={buildCursorHref({ minTs: data.page.pagination.newer_cursor })}
							class="fs-btn-ghost min-h-11"
						>
							<span aria-hidden="true">←</span> Newer
						</a>
					{:else}
						<button type="button" disabled class="fs-btn-ghost min-h-11">
							<span aria-hidden="true">←</span> Newer
						</button>
					{/if}

					{#if data.page.pagination.is_cursor_active}
						<a href={buildCursorHref({})} class="fs-meta fs-link">Latest listens</a>
					{/if}
				</div>

				<div>
					{#if data.page.pagination.has_older && data.page.pagination.older_cursor !== null}
						<a
							href={buildCursorHref({ maxTs: data.page.pagination.older_cursor })}
							class="fs-btn-ghost min-h-11"
						>
							Older <span aria-hidden="true">→</span>
						</a>
					{:else}
						<button type="button" disabled class="fs-btn-ghost min-h-11">
							Older <span aria-hidden="true">→</span>
						</button>
					{/if}
				</div>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</nav>
		{/if}
	</section>
</main>
