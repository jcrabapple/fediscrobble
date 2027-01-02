<script lang="ts">
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import { artistHref } from '#lib/entity-urls';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const filters = [
		{ id: 'all', label: 'All' },
		{ id: 'artist', label: 'Artists' },
		{ id: 'album', label: 'Albums' },
		{ id: 'track', label: 'Tracks' }
	] as const;

	function hrefFor(entityType: string, page = 1): string {
		const params: string[] = [];
		if (entityType !== 'all') params.push(`entity_type=${entityType}`);
		if (page > 1) params.push(`page=${page}`);
		const base = `/tag/${encodeURIComponent(data.normalizedTag)}`;
		return params.length > 0 ? `${base}?${params.join('&')}` : base;
	}
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->

<svelte:head>
	<title>#{data.tag} · FediScrobble</title>
	<link
		rel="canonical"
		href={`${data.publicOrigin}/tag/${encodeURIComponent(data.normalizedTag)}`}
	/>
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-8">
		<div class="flex flex-wrap items-end justify-between gap-3">
			<div>
				<p class="fs-meta text-[var(--fs-muted)]">Tag</p>
				<h1 class="fs-display">#{data.tag}</h1>
				<p class="fs-body mt-2 text-[var(--fs-muted)]">
					{data.totalCount.toLocaleString()}
					{data.totalCount === 1 ? 'entity' : 'entities'} tagged publicly
				</p>
			</div>
			<a href="/tags" class="fs-btn-ghost shrink-0">Browse all tags</a>
		</div>
	</section>

	<div class="mt-6 border-b border-[var(--fs-line)]">
		<nav aria-label="Filter by entity type" class="fs-tablist">
			{#each filters as filter (filter.id)}
				<a
					href={hrefFor(filter.id)}
					aria-current={data.entityType === filter.id ? 'page' : undefined}
					class="fs-tab"
				>
					{filter.label}
				</a>
			{/each}
		</nav>
	</div>

	<section class="mt-6">
		{#if data.items.length === 0}
			<div class="fs-panel p-6">
				<p class="fs-body text-[var(--fs-muted)]">No tagged entities in this filter.</p>
			</div>
		{:else}
			<ul class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each data.items as item (`${item.entity_type}:${item.artist}:${item.name}`)}
					<li class="flex items-center gap-4 px-4 py-3.5">
						{#if item.entity_type === 'album'}
							<AlbumArt
								src={item.cover_url}
								alt=""
								seed={`${item.artist}:${item.name}`}
								sizeClass="h-12 w-12"
								roundedClass="rounded-lg"
							/>
						{/if}
						<div class="min-w-0 flex-1">
							<p class="fs-body truncate">
								<a href={item.url} class="fs-link">{item.name}</a>
							</p>
							<p class="fs-meta truncate text-[var(--fs-muted)]">
								<a href={artistHref(item.artist)} class="fs-link-muted">{item.artist}</a>
								<span class="capitalize"> · {item.entity_type}</span>
							</p>
						</div>
						<span class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
							{item.tag_count}
							{item.tag_count === 1 ? 'listener' : 'listeners'}
						</span>
					</li>
				{/each}
			</ul>

			{#if data.totalPages > 1}
				<nav aria-label="Tag pagination" class="mt-6 flex items-center justify-between gap-3">
					{#if data.page > 1}
						<a href={hrefFor(data.entityType, data.page - 1)} class="fs-btn-secondary min-h-11">
							Newer
						</a>
					{:else}
						<span></span>
					{/if}
					<span class="fs-meta fs-tabular text-[var(--fs-muted)]">
						Page {data.page} of {data.totalPages}
					</span>
					{#if data.page < data.totalPages}
						<a href={hrefFor(data.entityType, data.page + 1)} class="fs-btn-secondary min-h-11">
							Older
						</a>
					{:else}
						<span></span>
					{/if}
				</nav>
			{/if}
		{/if}
	</section>
</main>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
