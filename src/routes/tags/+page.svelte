<script lang="ts">
	import FormField from '#lib/components/FormField.svelte';
	import { tagHref } from '#lib/entity-urls';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	function fontSize(weight: number): string {
		// 0.85rem .. 1.9rem scaled by normalized weight
		return `${(0.85 + weight * 1.05).toFixed(2)}rem`;
	}
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->

<svelte:head>
	<title>{data.q ? `Tags: ${data.q}` : 'Tags'} · FediScrobble</title>
	<link rel="canonical" href={`${data.publicOrigin}/tags`} />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-8">
		<h1 class="fs-display">Tags</h1>
		<p class="fs-body mt-2 max-w-[60ch] text-[var(--fs-muted)]">
			A folksonomy built by listeners on this node. Only public tags appear here; unlisted and
			followers-only tags stay on direct entity and profile views.
		</p>

		<form method="GET" action="/tags" class="mt-6 flex flex-wrap items-end gap-3">
			<FormField id="tags-q" label="Filter tags" class="min-w-[220px] flex-1">
				<input
					id="tags-q"
					type="search"
					name="q"
					value={data.q}
					maxlength="48"
					placeholder="e.g. shoegaze"
					class="fs-input w-full"
				/>
			</FormField>
			<button type="submit" class="fs-btn-primary min-h-11">Filter</button>
		</form>
	</section>

	<section class="mt-8">
		{#if data.tags.length === 0}
			<div class="fs-panel p-6">
				<p class="fs-body text-[var(--fs-muted)]">
					{data.q
						? `No public tags match “${data.q}”.`
						: 'No public tags have been added yet. Tag an artist, album, or track to get started.'}
				</p>
			</div>
		{:else}
			<p class="fs-meta mb-4 text-[var(--fs-muted)]">
				{data.tags.length.toLocaleString()}
				{data.tags.length === 1 ? 'tag' : 'tags'} across
				{data.totalTags.toLocaleString()} applications
			</p>
			<ul class="fs-panel flex flex-wrap items-baseline gap-x-4 gap-y-3 p-6">
				{#each data.tags as item (item.normalized_tag)}
					<li>
						<a
							href={tagHref(item.normalized_tag)}
							class="fs-link inline-flex items-baseline gap-1.5"
							style={`font-size: ${fontSize(item.weight)}`}
						>
							<span>{item.tag}</span>
							<span class="fs-meta fs-tabular text-[var(--fs-muted)]">{item.count}</span>
						</a>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</main>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
