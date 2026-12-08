<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let editingReleaseId = $state<string | null>(null);
	let coverInput = $state('');
	let coverSaving = $state(false);
	let coverError = $state<string | null>(null);

	let showPinFeatured = $state(false);
	let featType = $state<'album' | 'track' | 'artist'>('album');
	let featTitle = $state('');
	let featSubtitle = $state('');
	let featSaving = $state(false);

	let sharingKey = $state<string | null>(null);
	let shareStatus = $state<string | null>(null);
	let alsoPostMastodon = $state(true);

	let collageSize = $state<3 | 4 | 5>(3);
	let collageLabels = $state(true);
	let postingCollage = $state(false);
	let collageMsg = $state<string | null>(null);

	let digestEnabled = $state(false);
	let digestSize = $state<3 | 4 | 5>(3);
	let digestMastodon = $state(false);
	let digestSaving = $state(false);
	let digestMsg = $state<string | null>(null);

	let importMode = $state<'csv' | 'api'>('csv');
	let lastfmFile = $state<File | null>(null);
	let lastfmUsername = $state('');
	let lastfmApiKey = $state('');
	let importing = $state(false);
	let importMsg = $state<string | null>(null);

	$effect(() => {
		if (data.weeklyDigest) {
			digestEnabled = data.weeklyDigest.enabled;
			digestSize = data.weeklyDigest.size;
			digestMastodon = data.weeklyDigest.postToMastodon;
		}
	});

	let collageImageUrl = $derived(
		`/api/v1/actors/${encodeURIComponent(data.profile.username)}/collage.png?size=${collageSize}&period=${data.period}&labels=${collageLabels ? '1' : '0'}`
	);
	let badgeImageUrl = $derived(
		`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.profile.username)}/badge.svg`
	);
	let nowPlayingApiUrl = $derived(
		`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.profile.username)}/now-playing`
	);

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

	function openFeaturedEditor() {
		featType = data.featured?.type ?? 'album';
		featTitle = data.featured?.title ?? '';
		featSubtitle = data.featured?.subtitle ?? '';
		showPinFeatured = true;
	}

	async function saveFeatured(clear = false) {
		featSaving = true;
		try {
			await fetch('/api/settings/featured', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					featured: clear
						? null
						: {
								type: featType,
								title: featTitle,
								subtitle: featSubtitle
							}
				})
			});
			showPinFeatured = false;
			await invalidateAll();
		} finally {
			featSaving = false;
		}
	}

	async function shareSpin(opts: { scrobbleId?: string; useNowPlaying?: boolean; key: string }) {
		sharingKey = opts.key;
		shareStatus = null;
		try {
			const res = await fetch('/api/share-spin', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					scrobbleId: opts.scrobbleId,
					useNowPlaying: opts.useNowPlaying,
					postToMastodon: alsoPostMastodon
				})
			});
			if (!res.ok) {
				shareStatus = `Share failed (${res.status})`;
				return;
			}
			const body = (await res.json()) as { mastodonUrl?: string | null };
			shareStatus = body.mastodonUrl
				? `Shared spin to Fediverse & ${data.profile.instanceDomain}!`
				: 'Shared spin to ActivityPub followers!';
		} catch (err) {
			shareStatus = err instanceof Error ? err.message : 'Share error';
		} finally {
			sharingKey = null;
		}
	}

	async function postCollage() {
		postingCollage = true;
		collageMsg = null;
		try {
			const res = await fetch('/api/collage/post', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					size: collageSize,
					period: data.period,
					showLabels: collageLabels,
					postToMastodon: alsoPostMastodon
				})
			});
			const body = (await res.json()) as {
				mastodonUrl?: string | null;
				albumCount?: number;
				message?: string;
			};
			if (!res.ok) {
				collageMsg = body.message || `Collage post failed (${res.status})`;
				return;
			}
			collageMsg = body.mastodonUrl
				? `Published ${collageSize}x${collageSize} collage (${body.albumCount} albums) to Fediverse & ${data.profile.instanceDomain}!`
				: `Published ${collageSize}x${collageSize} collage (${body.albumCount} albums) to ActivityPub followers!`;
		} catch (err) {
			collageMsg = err instanceof Error ? err.message : 'Collage publish error';
		} finally {
			postingCollage = false;
		}
	}

	async function saveWeeklyDigest() {
		digestSaving = true;
		digestMsg = null;
		try {
			const res = await fetch('/api/settings/weekly-digest', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					enabled: digestEnabled,
					size: digestSize,
					postToMastodon: digestMastodon
				})
			});
			if (!res.ok) {
				digestMsg = `Save failed (${res.status})`;
				return;
			}
			digestMsg = digestEnabled
				? `Weekly ${digestSize}x${digestSize} digest enabled (Sundays 18:00 UTC).`
				: 'Weekly auto-digest paused.';
			await invalidateAll();
		} catch (err) {
			digestMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			digestSaving = false;
		}
	}

	async function runLastFmImport(e: SubmitEvent) {
		e.preventDefault();
		importing = true;
		importMsg = null;
		try {
			let res: Response;
			if (importMode === 'csv') {
				if (!lastfmFile) {
					importMsg = 'Choose a Last.fm CSV file first.';
					return;
				}
				const form = new FormData();
				form.append('file', lastfmFile);
				res = await fetch('/api/import/lastfm', { method: 'POST', body: form });
			} else {
				res = await fetch('/api/import/lastfm', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						mode: 'api',
						username: lastfmUsername.trim(),
						apiKey: lastfmApiKey.trim() || undefined
					})
				});
			}
			const body = (await res.json()) as {
				imported?: number;
				duplicates?: number;
				parsed?: number;
				message?: string;
			};
			if (!res.ok) {
				importMsg = body.message || `Import failed (${res.status})`;
				return;
			}
			importMsg = `Imported ${body.imported} scrobbles (${body.duplicates} duplicates skipped out of ${body.parsed}).`;
			lastfmFile = null;
			await invalidateAll();
		} catch (err) {
			importMsg = err instanceof Error ? err.message : 'Import error';
		} finally {
			importing = false;
		}
	}
</script>

<svelte:head>
	<title>{data.profile.displayName} — FediScrobble</title>
	<link rel="alternate" type="application/activity+json" href={data.profile.uri} />
	<meta property="og:type" content="profile" />
	<meta
		property="og:title"
		content={`${data.profile.displayName} (${data.profile.handle}) — FediScrobble`}
	/>
	<meta
		property="og:description"
		content={`${data.stats.totalScrobbles} scrobbles on FediScrobble — federated music tracking across ActivityPub.`}
	/>
	<meta
		property="og:url"
		content={`${data.publicOrigin}/users/${encodeURIComponent(data.profile.username)}`}
	/>
	<meta
		property="og:image"
		content={`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.profile.username)}/collage.png?size=3&period=7d`}
	/>
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<main class="mx-auto max-w-4xl px-6 py-10 text-zinc-100">
	<div class="flex items-center justify-between">
		<a href={resolve('/')} class="text-xs text-zinc-400 hover:text-zinc-200">&larr; FediScrobble</a>
		{#if data.isOwner}
			<label class="flex items-center gap-2 text-xs text-zinc-400">
				<input type="checkbox" bind:checked={alsoPostMastodon} class="rounded border-zinc-700" />
				Also cross-post "Share Spin" to {data.profile.instanceDomain}
			</label>
		{/if}
	</div>

	{#if shareStatus}
		<div
			class="mt-3 rounded-lg border border-teal-500/40 bg-teal-950/40 px-4 py-2 text-xs text-teal-300"
		>
			{shareStatus}
		</div>
	{/if}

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
				<p class="text-xs text-zinc-400">scrobbles</p>
				{#if data.isOwner}
					<button
						type="button"
						onclick={openFeaturedEditor}
						class="mt-1 text-xs text-teal-400 hover:underline"
					>
						{data.featured ? 'Edit featured pick' : 'Pin featured pick'}
					</button>
				{/if}
			</div>
		</div>

		{#if data.featured}
			<div class="mt-4 rounded-lg border border-zinc-800 bg-zinc-950/70 px-4 py-3">
				<p class="text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
					Featured {data.featured.type}
				</p>
				<p class="text-sm font-medium text-zinc-100">
					{data.featured.title}
					{#if data.featured.subtitle}
						<span class="text-zinc-400"> — {data.featured.subtitle}</span>
					{/if}
				</p>
			</div>
		{/if}

		{#if showPinFeatured && data.isOwner}
			<div class="mt-4 space-y-2 rounded-lg border border-zinc-700 bg-zinc-950 p-4 text-xs">
				<div class="flex gap-2">
					<select
						bind:value={featType}
						class="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-200"
					>
						<option value="album">Album</option>
						<option value="track">Track</option>
						<option value="artist">Artist</option>
					</select>
					<input
						type="text"
						bind:value={featTitle}
						placeholder="Title (e.g. Peripheral Vision)"
						class="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-zinc-100"
					/>
					<input
						type="text"
						bind:value={featSubtitle}
						placeholder="Artist / note (e.g. Turnover)"
						class="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-zinc-100"
					/>
				</div>
				<div class="flex gap-2">
					<button
						type="button"
						disabled={featSaving || !featTitle.trim()}
						onclick={() => saveFeatured(false)}
						class="rounded bg-teal-500 px-3 py-1 font-semibold text-zinc-950 disabled:opacity-50"
					>
						Save Pick
					</button>
					{#if data.featured}
						<button
							type="button"
							disabled={featSaving}
							onclick={() => saveFeatured(true)}
							class="rounded border border-zinc-700 px-3 py-1 text-rose-400"
						>
							Clear
						</button>
					{/if}
					<button
						type="button"
						onclick={() => (showPinFeatured = false)}
						class="rounded border border-zinc-800 px-3 py-1 text-zinc-400"
					>
						Cancel
					</button>
				</div>
			</div>
		{/if}

		{#if data.stats.nowPlaying}
			<div
				class="mt-5 flex items-center justify-between gap-4 rounded-lg border border-teal-500/40 bg-teal-950/30 p-4"
			>
				<div class="flex min-w-0 items-center gap-4">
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

				{#if data.isOwner}
					<button
						type="button"
						disabled={sharingKey === 'now'}
						onclick={() => shareSpin({ useNowPlaying: true, key: 'now' })}
						class="shrink-0 rounded-md bg-teal-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-teal-400 disabled:opacity-50"
					>
						{sharingKey === 'now' ? 'Sharing...' : 'Share Spin'}
					</button>
				{/if}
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
						<div class="flex shrink-0 items-center gap-3">
							{#if data.isOwner}
								<button
									type="button"
									disabled={sharingKey === item.id}
									onclick={() => shareSpin({ scrobbleId: item.id, key: item.id })}
									class="rounded border border-zinc-700 px-2 py-1 text-[11px] text-teal-300 hover:bg-zinc-800 disabled:opacity-50"
								>
									{sharingKey === item.id ? 'Sharing...' : 'Share Spin'}
								</button>
							{/if}
							<div class="text-right">
								<p class="text-xs text-zinc-400">{formatTimeAgo(item.listenedAt)}</p>
								<p class="text-[10px] text-zinc-500">
									{item.source}{item.visibility !== 'public' ? ` · ${item.visibility}` : ''}
								</p>
							</div>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<section class="mt-10 grid gap-6 md:grid-cols-2">
		<div class="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h2 class="text-sm font-semibold tracking-wide text-zinc-200 uppercase">Album Collage</h2>
				<div class="flex items-center gap-2 text-xs">
					<select
						bind:value={collageSize}
						class="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
					>
						<option value={3}>3x3</option>
						<option value={4}>4x4</option>
						<option value={5}>5x5</option>
					</select>
					<label class="flex items-center gap-1 text-zinc-400">
						<input type="checkbox" bind:checked={collageLabels} class="rounded border-zinc-700" />
						Labels
					</label>
				</div>
			</div>

			<div class="mt-3 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
				<img
					src={collageImageUrl}
					alt={`${collageSize}x${collageSize} top albums collage for ${data.profile.handle}`}
					class="w-full"
					loading="lazy"
				/>
			</div>

			<div class="mt-3 flex flex-wrap items-center gap-2">
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={collageImageUrl}
					download={`fediscrobble-${data.profile.username}-${collageSize}x${collageSize}-${data.period}.png`}
					class="rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
				>
					Download PNG
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{#if data.isOwner}
					<button
						type="button"
						disabled={postingCollage}
						onclick={postCollage}
						class="rounded-md bg-teal-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-teal-400 disabled:opacity-50"
					>
						{postingCollage ? 'Publishing...' : 'Post Collage to Fediverse'}
					</button>
				{/if}
			</div>

			{#if collageMsg}
				<p class="mt-2 text-xs text-teal-300">{collageMsg}</p>
			{/if}

			{#if data.isOwner && data.weeklyDigest}
				<div class="mt-5 border-t border-zinc-800 pt-4 text-xs">
					<h3 class="font-semibold text-zinc-200">Weekly Auto-Digest</h3>
					<p class="mt-0.5 text-[11px] text-zinc-400">
						Opt in to automatically publish your 7-day collage every Sunday (18:00 UTC) with full
						alt text.
					</p>
					<div class="mt-3 flex flex-wrap items-center gap-3">
						<label class="flex items-center gap-1.5 text-zinc-200">
							<input type="checkbox" bind:checked={digestEnabled} class="rounded border-zinc-700" />
							Enable weekly digest
						</label>
						<select
							bind:value={digestSize}
							class="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-200"
						>
							<option value={3}>3x3</option>
							<option value={4}>4x4</option>
							<option value={5}>5x5</option>
						</select>
						<label class="flex items-center gap-1.5 text-zinc-300">
							<input
								type="checkbox"
								bind:checked={digestMastodon}
								class="rounded border-zinc-700"
							/>
							Cross-post to {data.profile.instanceDomain}
						</label>
						<button
							type="button"
							disabled={digestSaving}
							onclick={saveWeeklyDigest}
							class="rounded border border-teal-500/50 px-2.5 py-1 font-medium text-teal-300 hover:bg-teal-950/50 disabled:opacity-50"
						>
							Save
						</button>
					</div>
					{#if digestMsg}
						<p class="mt-2 text-[11px] text-teal-300">{digestMsg}</p>
					{/if}
				</div>
			{/if}
		</div>

		<div class="space-y-6">
			<div class="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
				<h2 class="text-sm font-semibold tracking-wide text-zinc-200 uppercase">
					Embeds &amp; CORS Read API
				</h2>
				<p class="mt-1 text-xs text-zinc-400">
					Add your profile link to your Mastodon metadata fields (<code>rel="me"</code>) or embed
					your live listening badge anywhere.
				</p>
				<div class="mt-3">
					<img
						src={`/api/v1/actors/${encodeURIComponent(data.profile.username)}/badge.svg`}
						alt={`Live listening badge for ${data.profile.handle}`}
						class="h-8"
					/>
				</div>
				<div class="mt-3 space-y-1.5 text-[11px] text-zinc-400">
					<p>
						Badge SVG: <code class="break-all text-zinc-200">{badgeImageUrl}</code>
					</p>
					<p>
						Now Playing JSON: <code class="break-all text-zinc-200">{nowPlayingApiUrl}</code>
					</p>
				</div>
			</div>

			{#if data.isOwner}
				<div class="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
					<h2 class="text-sm font-semibold tracking-wide text-zinc-200 uppercase">
						Import &amp; Data Portability
					</h2>
					<p class="mt-1 text-xs text-zinc-400">
						Import historical plays from Last.fm (quietly, without spamming followers) or export
						your entire history at any time.
					</p>

					<div class="mt-3 flex gap-2 text-xs">
						<button
							type="button"
							onclick={() => (importMode = 'csv')}
							class={`rounded px-2.5 py-1 ${
								importMode === 'csv'
									? 'bg-teal-500 font-semibold text-zinc-950'
									: 'border border-zinc-700 text-zinc-300'
							}`}
						>
							Last.fm CSV
						</button>
						<button
							type="button"
							onclick={() => (importMode = 'api')}
							class={`rounded px-2.5 py-1 ${
								importMode === 'api'
									? 'bg-teal-500 font-semibold text-zinc-950'
									: 'border border-zinc-700 text-zinc-300'
							}`}
						>
							Last.fm API
						</button>
					</div>

					<form onsubmit={runLastFmImport} class="mt-3 space-y-2 text-xs">
						{#if importMode === 'csv'}
							<input
								type="file"
								accept=".csv,text/csv"
								onchange={(e) => {
									const files = e.currentTarget.files;
									lastfmFile = files && files.length > 0 ? files[0] : null;
								}}
								class="block w-full text-xs text-zinc-300 file:mr-3 file:rounded file:border-0 file:bg-zinc-800 file:px-3 file:py-1 file:text-xs file:text-zinc-200"
							/>
						{:else}
							<input
								type="text"
								bind:value={lastfmUsername}
								required
								placeholder="Last.fm username"
								class="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-zinc-100"
							/>
							<input
								type="password"
								bind:value={lastfmApiKey}
								placeholder="Last.fm API key (optional if set on server)"
								class="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-zinc-100"
							/>
						{/if}
						<button
							type="submit"
							disabled={importing}
							class="rounded-md bg-teal-500 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-teal-400 disabled:opacity-50"
						>
							{importing ? 'Importing...' : 'Import Last.fm History'}
						</button>
					</form>

					{#if importMsg}
						<p class="mt-2 text-xs text-teal-300">{importMsg}</p>
					{/if}

					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<div class="mt-5 flex flex-wrap gap-2 border-t border-zinc-800 pt-4 text-xs">
						<a
							href="/api/export?format=listenbrainz"
							class="rounded-md border border-zinc-700 px-3 py-1.5 font-medium text-zinc-200 hover:bg-zinc-800"
						>
							Export ListenBrainz JSON
						</a>
						<a
							href="/api/export?format=activitystreams"
							class="rounded-md border border-zinc-700 px-3 py-1.5 font-medium text-zinc-200 hover:bg-zinc-800"
						>
							Export ActivityStreams JSON-LD
						</a>
					</div>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</div>
			{/if}
		</div>
	</section>
</main>
