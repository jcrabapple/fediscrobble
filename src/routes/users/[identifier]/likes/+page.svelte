<script lang="ts">
	import { page } from '$app/state';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let profileBasePath = $derived(
		page.url.pathname.startsWith('/@')
			? `/@${encodeURIComponent(data.profile.username)}`
			: `/users/${encodeURIComponent(data.profile.username)}`
	);

	function formatTimeAgo(date: Date | string): string {
		const ms = Date.now() - new Date(date).getTime();
		const mins = Math.max(0, Math.floor(ms / 60_000));
		if (mins < 1) return 'just now';
		if (mins < 60) return `${mins}m ago`;
		const hrs = Math.floor(mins / 60);
		if (hrs < 24) return `${hrs}h ago`;
		const days = Math.floor(hrs / 24);
		if (days < 30) return `${days}d ago`;
		return new Date(date).toLocaleDateString();
	}
</script>

<svelte:head>
	<title>Likes — {data.profile.displayName || data.profile.username} — FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-4xl px-4 pt-6 pb-14 sm:px-6">
	<div class="mb-6 flex flex-wrap items-center justify-between gap-4">
		<div>
			<!-- eslint-disable svelte/no-navigation-without-resolve -->
			<a href={profileBasePath} class="fs-meta font-medium text-[var(--fs-accent)] hover:underline">
				← Back to {data.profile.displayName || data.profile.username}
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
			<h1 class="fs-display mt-2">Liked tracks</h1>
			<p class="fs-meta mt-1 text-[var(--fs-muted)]">
				{data.totalCount.toLocaleString()}
				{data.totalCount === 1 ? 'loved track' : 'loved tracks'} for {data.profile.handle}
			</p>
		</div>
	</div>

	{#if data.items.length === 0}
		<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">
			No loved tracks yet. Love a track in FediScrobble Android, Pano Scrobbler, or Web Scrobbler
			and it will appear here.
		</div>
	{:else}
		<ul class="fs-panel divide-y divide-[var(--fs-line)]">
			{#each data.items as item (item.normalizedTrackKey)}
				<li class="flex items-center justify-between gap-4 px-4 py-3.5">
					<div class="flex min-w-0 items-center gap-3.5">
						<AlbumArt
							src={item.coverUrl}
							alt={item.albumName || item.trackName}
							seed={`${item.artistName}:${item.albumName || item.trackName}`}
							sizeClass="h-11 w-11"
						/>
						<div class="min-w-0 flex-1">
							<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
								<span class="mr-1.5 text-[var(--fs-accent)]" aria-hidden="true">♥</span>
								{item.trackName}
							</p>
							<p class="fs-meta truncate text-[var(--fs-muted)]">
								{item.artistName}
								{#if item.albumName}
									<span> · {item.albumName}</span>
								{/if}
							</p>
						</div>
					</div>
					<p class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
						{formatTimeAgo(item.createdAt)}
					</p>
				</li>
			{/each}
		</ul>

		{#if data.totalPages > 1}
			<nav aria-label="Likes pagination" class="mt-6 flex items-center justify-between gap-4">
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				{#if data.page > 1}
					<a href={`${profileBasePath}/likes?page=${data.page - 1}`} class="fs-btn-ghost">
						← Previous
					</a>
				{:else}
					<span aria-disabled="true" class="fs-btn-ghost pointer-events-none opacity-40">
						← Previous
					</span>
				{/if}

				<p class="fs-meta fs-tabular text-[var(--fs-muted)]">
					Page {data.page} of {data.totalPages}
				</p>

				{#if data.page < data.totalPages}
					<a href={`${profileBasePath}/likes?page=${data.page + 1}`} class="fs-btn-ghost">
						Next →
					</a>
				{:else}
					<span aria-disabled="true" class="fs-btn-ghost pointer-events-none opacity-40">
						Next →
					</span>
				{/if}
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</nav>
		{/if}
	{/if}
</main>
