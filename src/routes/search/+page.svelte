<script lang="ts">
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';
	import { artistHref } from '#lib/entity-urls';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const tabs = [
		{ id: 'all', label: 'All' },
		{ id: 'actors', label: 'Listeners' },
		{ id: 'artists', label: 'Artists' },
		{ id: 'albums', label: 'Albums' },
		{ id: 'tracks', label: 'Tracks' },
		{ id: 'tags', label: 'Tags' }
	] as const;

	function buildTabHref(nextType: string, nextScope = data.scope): string {
		const parts: string[] = [];
		if (data.q) parts.push(`q=${encodeURIComponent(data.q)}`);
		if (nextType !== 'all') parts.push(`type=${encodeURIComponent(nextType)}`);
		if (nextScope === 'me') parts.push('scope=me');
		return parts.length > 0 ? `/search?${parts.join('&')}` : '/search';
	}

	let totalHits = $derived(
		data.results
			? data.results.actors.length +
					data.results.artists.length +
					data.results.albums.length +
					data.results.tracks.length +
					data.results.tags.length
			: 0
	);
</script>

<svelte:head>
	<title>{data.q ? `Search: ${data.q}` : 'Search'} · FediScrobble</title>
	<meta name="robots" content="noindex, follow" />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-8">
		<h1 class="fs-display">Search</h1>
		<p class="fs-body mt-2 max-w-[60ch] text-[var(--fs-muted)]">
			Find listeners, artists, albums, tracks, and tags across this FediScrobble node or inside your
			own listening history.
		</p>

		<form method="GET" action="/search" class="mt-6 grid items-end gap-3 sm:grid-cols-12">
			<input type="hidden" name="type" value={data.type} />
			<FormField
				id="search-page-q"
				label="Search query"
				class={data.isSignedIn ? 'sm:col-span-7' : 'sm:col-span-9'}
			>
				<input
					id="search-page-q"
					type="search"
					name="q"
					value={data.q}
					maxlength="100"
					required
					placeholder="Artist, album, track, tag, or listener handle"
					class="fs-input w-full"
				/>
			</FormField>

			{#if data.isSignedIn}
				<FormField id="search-page-scope" label="Scope" class="sm:col-span-3">
					<select id="search-page-scope" name="scope" value={data.scope} class="fs-input w-full">
						<option value="global">Global</option>
						<option value="me">My library</option>
					</select>
				</FormField>
			{/if}

			<button type="submit" class="fs-btn-primary min-h-11 sm:col-span-2">Search</button>
		</form>

		{#if data.authRequiredNotice}
			<StatusBanner
				message="Sign in to search your personal library. Showing global results instead."
				tone="warning"
				class="mt-4"
			/>
		{/if}
	</section>

	{#if data.q && data.results}
		<div class="mt-8 border-b border-[var(--fs-line)]">
			<nav aria-label="Result categories" class="fs-tablist">
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				{#each tabs as tab (tab.id)}
					{#if !(data.scope === 'me' && tab.id === 'actors')}
						<a
							href={buildTabHref(tab.id)}
							aria-current={data.type === tab.id ? 'page' : undefined}
							class="fs-tab"
						>
							{tab.label}
						</a>
					{/if}
				{/each}
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</nav>
		</div>

		{#if totalHits === 0}
			<div class="fs-panel mt-6 p-6">
				<p class="fs-body text-[var(--fs-muted)]">
					No matching {data.type === 'all' ? 'results' : data.type} found for “{data.q}”. Try a
					shorter query or switch between Global and My library.
				</p>
			</div>
		{:else}
			<div class="mt-8 space-y-10">
				{#if data.results.actors.length > 0}
					<section>
						<h2 class="fs-h2 mb-4">Listeners</h2>
						<ul
							class="fs-panel divide-y divide-[var(--fs-line)] sm:grid sm:grid-cols-2 sm:divide-y-0"
						>
							{#each data.results.actors as actor (actor.handle)}
								<li
									class="min-w-0 border-b border-[var(--fs-line)] last:border-b-0 sm:odd:border-r sm:[&:nth-last-child(-n+2)]:border-b-0"
								>
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a
										href={actor.url}
										class="flex items-center gap-3.5 px-4 py-3.5 hover:bg-[var(--fs-surface-raised)]"
									>
										{#if actor.avatar_url}
											<img
												src={actor.avatar_url}
												alt=""
												class="h-10 w-10 shrink-0 rounded-full object-cover"
											/>
										{:else}
											<span
												aria-hidden="true"
												class="fs-body flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/18 font-bold text-[var(--fs-accent)]"
											>
												{(actor.display_name || actor.handle).slice(0, 1).toUpperCase()}
											</span>
										{/if}
										<div class="min-w-0">
											<p class="fs-body fs-link truncate">{actor.display_name}</p>
											<p class="fs-meta truncate text-[var(--fs-muted)]">{actor.handle}</p>
										</div>
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								</li>
							{/each}
						</ul>
					</section>
				{/if}

				{#if data.results.artists.length > 0}
					<section>
						<h2 class="fs-h2 mb-4">Artists</h2>
						<ul class="fs-panel divide-y divide-[var(--fs-line)]">
							{#each data.results.artists as artist (artist.artist)}
								<li class="flex items-center justify-between gap-3 px-4 py-3">
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a href={artist.url} class="fs-body fs-link truncate">{artist.artist}</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
									<span class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
										{artist.plays.toLocaleString()}
										{artist.plays === 1 ? 'play' : 'plays'}
									</span>
								</li>
							{/each}
						</ul>
					</section>
				{/if}

				{#if data.results.albums.length > 0}
					<section>
						<h2 class="fs-h2 mb-4">Albums</h2>
						<div class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
							{#each data.results.albums as album (album.release_id)}
								<div class="flex min-w-0 flex-col">
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a href={album.url} class="group flex min-w-0 flex-col">
										<AlbumArt
											src={album.cover_url}
											alt=""
											seed={`${album.artist}:${album.album}`}
											sizeClass="aspect-square w-full"
											roundedClass="rounded-xl"
										/>
										<span class="fs-body fs-link mt-2 truncate">{album.album}</span>
									</a>
									<a href={artistHref(album.artist)} class="fs-meta fs-link-muted truncate">
										{album.artist}
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
									<span class="fs-meta fs-tabular text-[var(--fs-muted)]">
										{album.plays.toLocaleString()}
										{album.plays === 1 ? 'play' : 'plays'}
									</span>
								</div>
							{/each}
						</div>
					</section>
				{/if}

				{#if data.results.tracks.length > 0}
					<section>
						<h2 class="fs-h2 mb-4">Tracks</h2>
						<ul class="fs-panel divide-y divide-[var(--fs-line)]">
							{#each data.results.tracks as track (`${track.artist}::${track.track}`)}
								<li class="flex items-center justify-between gap-3 px-4 py-3">
									<div class="min-w-0">
										<!-- eslint-disable svelte/no-navigation-without-resolve -->
										<p class="fs-body truncate">
											<a href={track.url} class="fs-link">{track.track}</a>
										</p>
										<p class="fs-meta truncate text-[var(--fs-muted)]">
											<a href={artistHref(track.artist)} class="fs-link-muted">{track.artist}</a>
											{#if track.album}
												<span> · {track.album}</span>
											{/if}
										</p>
										<!-- eslint-enable svelte/no-navigation-without-resolve -->
									</div>
									<span class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
										{track.plays.toLocaleString()}
										{track.plays === 1 ? 'play' : 'plays'}
									</span>
								</li>
							{/each}
						</ul>
					</section>
				{/if}
				{#if data.results.tags.length > 0}
					<section>
						<h2 class="fs-h2 mb-4">Tags</h2>
						<ul class="fs-panel divide-y divide-[var(--fs-line)]">
							{#each data.results.tags as tagItem (tagItem.url)}
								<li class="flex items-center justify-between gap-3 px-4 py-3">
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a href={tagItem.url} class="fs-body fs-link truncate">#{tagItem.tag}</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
									<span class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
										{tagItem.count.toLocaleString()}
										{tagItem.count === 1 ? 'tagged item' : 'tagged items'}
									</span>
								</li>
							{/each}
						</ul>
					</section>
				{/if}
			</div>
		{/if}
	{/if}
</main>
