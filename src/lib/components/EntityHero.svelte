<script lang="ts">
	import type { Snippet } from 'svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import { albumHref, artistHref, tagHref } from '#lib/entity-urls';

	interface Props {
		entityType: 'artist' | 'album' | 'track';
		title: string;
		artistName: string;
		albumName?: string | null;
		imageUrl?: string | null;
		seed: string;
		metaLine?: string | null;
		totalPlays: number;
		totalListeners: number;
		viewerPlays?: number | null;
		viewerPlaysHref?: string | null;
		loveCount?: number | null;
		tags?: Array<{ tag: string; count: number; source: string }>;
		bio?: { summary: string; source: string | null; url: string | null } | null;
		backHref?: string;
		backLabel?: string;
		actions?: Snippet;
	}

	let {
		entityType,
		title,
		artistName,
		albumName = null,
		imageUrl = null,
		seed,
		metaLine = null,
		totalPlays,
		totalListeners,
		viewerPlays = null,
		viewerPlaysHref = null,
		loveCount = null,
		tags = [],
		bio = null,
		backHref = '/listens',
		backLabel = 'All listens',
		actions
	}: Props = $props();

	let bioExpanded = $state(false);
</script>

<section class="fs-panel-warm p-5 sm:p-8">
	<div class="mb-4">
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<a href={backHref} class="fs-meta fs-link">
			<span aria-hidden="true">←</span>
			{backLabel}
		</a>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</div>

	<div class="flex flex-col gap-5 sm:flex-row sm:items-start sm:gap-7">
		<AlbumArt
			src={imageUrl}
			alt=""
			{seed}
			sizeClass="h-24 w-24 sm:h-[11.5rem] sm:w-[11.5rem]"
			roundedClass="rounded-xl"
			priority={true}
			width={184}
			height={184}
		/>

		<div class="min-w-0 flex-1">
			<p class="text-xs font-semibold tracking-[0.09em] text-[var(--fs-accent)] uppercase">
				{entityType}
			</p>
			<h1 class="fs-display mt-1 [overflow-wrap:anywhere]">{title}</h1>

			{#if entityType === 'album'}
				<p class="fs-body mt-1.5 text-[var(--fs-muted)]">
					by
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a href={artistHref(artistName)} class="fs-link">{artistName}</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</p>
			{:else if entityType === 'track'}
				<p
					class="fs-body mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[var(--fs-muted)]"
				>
					<span>
						by
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a href={artistHref(artistName)} class="fs-link">{artistName}</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</span>
					{#if albumName}
						<span>
							· on
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a href={albumHref(artistName, albumName)} class="fs-link">{albumName}</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						</span>
					{/if}
				</p>
			{/if}

			{#if metaLine}
				<p class="fs-meta fs-tabular mt-1.5 text-[var(--fs-muted)]">{metaLine}</p>
			{/if}

			<!-- Inline dl catalogue annotations (no detached KPI card rows) -->
			<dl class="mt-5 flex flex-wrap gap-x-7 gap-y-3 border-t border-[var(--fs-line)] pt-4">
				<div>
					<dt class="fs-meta text-[var(--fs-muted)]">Total plays</dt>
					<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-ink)]">
						{totalPlays.toLocaleString()}
					</dd>
				</div>
				<div>
					<dt class="fs-meta text-[var(--fs-muted)]">Listeners</dt>
					<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-ink)]">
						{totalListeners.toLocaleString()}
					</dd>
				</div>
				{#if viewerPlays !== null}
					<div>
						<dt class="fs-meta text-[var(--fs-muted)]">Your plays</dt>
						<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-accent)]">
							{#if viewerPlaysHref}
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={viewerPlaysHref}
									class="fs-link inline-flex items-baseline gap-1 font-semibold"
								>
									<span>{viewerPlays.toLocaleString()}</span>
									<span aria-hidden="true">→</span>
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{:else}
								{viewerPlays.toLocaleString()}
							{/if}
						</dd>
					</div>
				{/if}
				{#if entityType === 'track' && loveCount !== null}
					<div>
						<dt class="fs-meta text-[var(--fs-muted)]">Loves</dt>
						<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-ink)]">
							{loveCount.toLocaleString()}
						</dd>
					</div>
				{/if}
			</dl>

			{#if tags.length > 0}
				<div class="mt-4 flex flex-wrap items-center gap-1.5" aria-label="Community tags">
					{#each tags as item (item.tag)}
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a
							href={tagHref(item.tag)}
							class="fs-pill !border-[var(--fs-line)] !bg-[var(--fs-surface-raised)]/80 !px-2.5 !py-0.5 !text-[var(--fs-muted)] hover:!text-[var(--fs-accent)]"
						>
							{item.tag}
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					{/each}
				</div>
			{/if}

			{#if bio?.summary}
				<div class="mt-4 max-w-[65ch]">
					<p class="fs-body text-[var(--fs-muted)] {bioExpanded ? '' : 'line-clamp-4'}">
						{bio.summary}
					</p>
					<div class="mt-1.5 flex flex-wrap items-center gap-3">
						{#if bio.summary.length > 240}
							<button
								type="button"
								aria-expanded={bioExpanded}
								onclick={() => {
									bioExpanded = !bioExpanded;
								}}
								class="fs-meta fs-link cursor-pointer"
							>
								{bioExpanded ? 'Show less' : 'Read more'}
							</button>
						{/if}
						{#if bio.url}
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={bio.url}
								target="_blank"
								rel="noopener noreferrer"
								class="fs-meta fs-link-muted"
							>
								Source: {bio.source === 'wikipedia' ? 'Wikipedia' : 'MusicBrainz'}
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{/if}
					</div>
				</div>
			{/if}

			{#if actions}
				<div class="mt-5 flex flex-wrap items-center gap-3">
					{@render actions()}
				</div>
			{/if}
		</div>
	</div>
</section>
