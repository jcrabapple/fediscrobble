<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let editingReleaseId = $state<string | null>(null);
	let coverInput = $state('');
	let coverSaving = $state(false);
	let coverError = $state<string | null>(null);

	function formatTimeAgo(dateVal: Date | string): string {
		const date = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
		const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
		if (diffSec < 60) return 'just now';
		if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
		if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
		return `${Math.floor(diffSec / 86400)}d ago`;
	}

	function startPinCover(releaseId: string, currentUrl: string | null) {
		editingReleaseId = releaseId;
		coverInput = currentUrl ?? '';
		coverError = null;
	}

	async function saveCover(releaseId: string) {
		coverSaving = true;
		coverError = null;
		try {
			const res = await fetch(`/api/releases/${encodeURIComponent(releaseId)}/cover`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ coverUrl: coverInput.trim() || null })
			});
			if (!res.ok) {
				coverError = `Save failed (${res.status})`;
				return;
			}
			editingReleaseId = null;
			await invalidateAll();
		} catch (err) {
			coverError = err instanceof Error ? err.message : 'Network error';
		} finally {
			coverSaving = false;
		}
	}
</script>

<svelte:head>
	<title>{data.profile.displayName} — FediScrobble</title>
	<link rel="alternate" type="application/activity+json" href={data.profile.uri} />
</svelte:head>

<main class="mx-auto max-w-4xl px-6 py-10 text-zinc-100">
	<a href={resolve('/')} class="text-xs text-zinc-400 hover:text-zinc-200">&larr; FediScrobble</a>

	<section class="mt-5 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
		<div class="flex flex-wrap items-center justify-between gap-4">
			<div class="flex items-center gap-4">
				{#if data.profile.avatarUrl}
					<img
						src={data.profile.avatarUrl}
						alt={data.profile.displayName}
						class="h-14 w-14 rounded-full border border-zinc-700 object-cover"
					/>
				{/if}
				<div>
					<h1 class="text-xl font-semibold">{data.profile.displayName}</h1>
					<p class="text-sm text-teal-400">{data.profile.handle}</p>
					<p class="mt-0.5 text-xs text-zinc-400">{data.profile.summary}</p>
				</div>
			</div>
			<div class="text-right">
				<p class="text-2xl font-semibold text-zinc-100">{data.stats.totalScrobbles}</p>
				<p class="text-xs text-zinc-400">total scrobbles</p>
			</div>
		</div>

		{#if data.stats.nowPlaying}
			<div
				class="mt-5 flex items-center gap-4 rounded-lg border border-teal-500/40 bg-teal-950/30 p-4"
			>
				{#if data.stats.nowPlaying.coverUrl}
					<img
						src={data.stats.nowPlaying.coverUrl}
						alt={data.stats.nowPlaying.albumName || data.stats.nowPlaying.trackName}
						class="h-12 w-12 rounded object-cover"
					/>
				{:else}
					<div
						class="flex h-12 w-12 items-center justify-center rounded bg-zinc-800 text-xs text-teal-400"
					>
						LIVE
					</div>
				{/if}
				<div class="min-w-0">
					<p class="text-[11px] font-semibold tracking-wider text-teal-400 uppercase">
						Now Playing
					</p>
					<p class="truncate text-sm font-medium text-zinc-100">
						{data.stats.nowPlaying.trackName}
					</p>
					<p class="truncate text-xs text-zinc-300">
						{data.stats.nowPlaying.artistName}
						{#if data.stats.nowPlaying.albumName}
							<span class="text-zinc-500"> · {data.stats.nowPlaying.albumName}</span>
						{/if}
					</p>
				</div>
			</div>
		{/if}
	</section>

	<div class="mt-8 flex items-center justify-between">
		<h2 class="text-sm font-semibold tracking-wide text-zinc-300 uppercase">Charts</h2>
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<nav class="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-1 text-xs">
			{#each ['7d', '30d', 'all'] as p (p)}
				<a
					href={`${resolve('/users/[identifier]', { identifier: data.profile.username })}?period=${p}`}
					class={`rounded-md px-3 py-1 font-medium ${
						data.period === p ? 'bg-teal-500 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
					}`}
				>
					{p === '7d' ? '7 days' : p === '30d' ? '30 days' : 'All time'}
				</a>
			{/each}
		</nav>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</div>

	<div class="mt-4 grid gap-6 md:grid-cols-3">
		<section class="md:col-span-2">
			<h3 class="mb-3 text-xs font-medium text-zinc-400 uppercase">Top Albums</h3>
			{#if data.stats.topAlbums.length === 0}
				<p class="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4 text-sm text-zinc-500">
					No album plays in this period yet.
				</p>
			{:else}
				<div class="grid grid-cols-3 gap-3">
					{#each data.stats.topAlbums as album (album.releaseId)}
						<div class="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/60">
							{#if album.coverUrl}
								<img
									src={album.coverUrl}
									alt={`${album.artistName} - ${album.albumName}`}
									class="aspect-square w-full object-cover"
								/>
							{:else}
								<div
									class="flex aspect-square w-full items-center justify-center bg-zinc-800 p-2 text-center text-xs text-zinc-500"
								>
									{album.albumName}
								</div>
							{/if}
							<div class="p-2">
								<p class="truncate text-xs font-medium text-zinc-100">{album.albumName}</p>
								<p class="truncate text-[11px] text-zinc-400">{album.artistName}</p>
								<div class="mt-1 flex items-center justify-between text-[11px] text-zinc-500">
									<span>{album.playCount} plays</span>
									{#if data.isOwner}
										<button
											type="button"
											onclick={() =>
												startPinCover(album.releaseId, album.customCoverUrl ?? album.coverUrl)}
											class="text-teal-400 hover:underline"
										>
											Pin art
										</button>
									{/if}
								</div>
								{#if editingReleaseId === album.releaseId}
									<div class="mt-2 space-y-1.5 border-t border-zinc-800 pt-2">
										<input
											type="url"
											bind:value={coverInput}
											placeholder="https://... cover image"
											class="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-100"
										/>
										{#if coverError}
											<p class="text-[11px] text-rose-400">{coverError}</p>
										{/if}
										<div class="flex gap-1.5">
											<button
												type="button"
												disabled={coverSaving}
												onclick={() => saveCover(album.releaseId)}
												class="rounded bg-teal-500 px-2 py-0.5 text-[11px] font-medium text-zinc-950"
											>
												Save
											</button>
											<button
												type="button"
												onclick={() => (editingReleaseId = null)}
												class="rounded border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-300"
											>
												Cancel
											</button>
										</div>
									</div>
								{/if}
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</section>

		<section>
			<h3 class="mb-3 text-xs font-medium text-zinc-400 uppercase">Top Artists</h3>
			{#if data.stats.topArtists.length === 0}
				<p class="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4 text-sm text-zinc-500">
					No plays yet.
				</p>
			{:else}
				<ul class="divide-y divide-zinc-800 rounded-lg border border-zinc-800 bg-zinc-900/50">
					{#each data.stats.topArtists as artist, i (artist.artistName)}
						<li class="flex items-center justify-between px-3 py-2 text-xs">
							<span class="truncate text-zinc-200">
								<span class="mr-2 text-zinc-500">{i + 1}.</span>{artist.artistName}
							</span>
							<span class="ml-2 shrink-0 font-mono text-zinc-400">{artist.playCount}</span>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	</div>

	<section class="mt-10">
		<h2 class="mb-3 text-sm font-semibold tracking-wide text-zinc-300 uppercase">Recent Tracks</h2>
		{#if data.stats.recentScrobbles.length === 0}
			<p class="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4 text-sm text-zinc-500">
				No scrobbles recorded yet.
			</p>
		{:else}
			<ul class="divide-y divide-zinc-800 rounded-xl border border-zinc-800 bg-zinc-900/50">
				{#each data.stats.recentScrobbles as item (item.id)}
					<li class="flex items-center justify-between gap-4 px-4 py-3">
						<div class="flex min-w-0 items-center gap-3">
							{#if item.coverUrl}
								<img
									src={item.coverUrl}
									alt={item.albumName || item.trackName}
									class="h-10 w-10 shrink-0 rounded object-cover"
								/>
							{:else}
								<div class="h-10 w-10 shrink-0 rounded bg-zinc-800"></div>
							{/if}
							<div class="min-w-0">
								<p class="truncate text-sm font-medium text-zinc-100">{item.trackName}</p>
								<p class="truncate text-xs text-zinc-400">
									{item.artistName}
									{#if item.albumName}
										<span class="text-zinc-500"> · {item.albumName}</span>
									{/if}
								</p>
							</div>
						</div>
						<div class="shrink-0 text-right">
							<p class="text-xs text-zinc-400">{formatTimeAgo(item.listenedAt)}</p>
							<p class="text-[10px] text-zinc-500">{item.source}</p>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</main>
