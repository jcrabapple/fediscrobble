<script lang="ts">
	import { page } from '$app/state';
	import ProfileSubpageHeader from '#lib/components/ProfileSubpageHeader.svelte';
	import { artistHref } from '#lib/entity-urls';
	import { getProfileBasePath } from '#lib/profile-navigation';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const profileHref = $derived(getProfileBasePath(page.url.pathname, data.profile));
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->

<svelte:head>
	<title>{data.profile.displayName} · Tags · FediScrobble</title>
	{#if data.profile.username}
		<link
			rel="canonical"
			href={`${data.publicOrigin}/users/${encodeURIComponent(data.profile.username)}/tags`}
		/>
	{/if}
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<ProfileSubpageHeader
		profile={data.profile}
		basePath={profileHref}
		activeSection="tags"
		heading="Tag cloud"
	>
		{#snippet subtitle()}
			<p class="fs-body mt-1 text-[var(--fs-muted)]">
				{data.totalTags.toLocaleString()} tag {data.totalTags === 1
					? 'application'
					: 'applications'}
				across artists, albums, and tracks.
				{#if !data.includeFollowersOnly}
					Followers-only tags are hidden from this view.
				{/if}
			</p>
			<p class="fs-meta mt-2">
				<a href="/tags" class="fs-link">Browse node tags</a>
			</p>
		{/snippet}
	</ProfileSubpageHeader>

	<section class="mt-8">
		{#if data.tags.length === 0}
			<div class="fs-panel p-6">
				<p class="fs-body text-[var(--fs-muted)]">
					No tags yet. {data.isOwner ? 'Add tags from any artist, album, or track page.' : ''}
				</p>
			</div>
		{:else}
			<ul class="fs-panel flex flex-wrap items-baseline gap-x-4 gap-y-3 p-6">
				{#each data.tags as item (item.normalized_tag)}
					<li>
						<a
							href={`${profileHref}/tags?tag=${encodeURIComponent(item.normalized_tag)}`}
							aria-current={data.selectedTag?.toLowerCase() === item.tag.toLowerCase()
								? 'true'
								: undefined}
							class="fs-link inline-flex items-baseline gap-1.5"
							style={`font-size: ${(0.85 + item.weight * 1.05).toFixed(2)}rem`}
						>
							<span>{item.tag}</span>
							<span class="fs-meta fs-tabular text-[var(--fs-muted)]">{item.count}</span>
						</a>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	{#if data.selectedTag}
		<section class="mt-8">
			<h2 class="fs-h2 mb-4">Tagged “{data.selectedTag}”</h2>
			{#if data.taggedEntities.length === 0}
				<div class="fs-panel p-6">
					<p class="fs-body text-[var(--fs-muted)]">No visible entities carry this tag.</p>
				</div>
			{:else}
				<ul class="fs-panel divide-y divide-[var(--fs-line)]">
					{#each data.taggedEntities as item (`${item.entity_type}:${item.artist}:${item.name}`)}
						<li class="flex items-center justify-between gap-3 px-4 py-3">
							<div class="min-w-0">
								<p class="fs-body truncate">
									<a href={item.url} class="fs-link">{item.name}</a>
								</p>
								<p class="fs-meta truncate text-[var(--fs-muted)]">
									<a href={artistHref(item.artist)} class="fs-link-muted">{item.artist}</a>
									<span class="capitalize"> · {item.entity_type}</span>
								</p>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}
</main>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
