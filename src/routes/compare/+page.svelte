<script lang="ts">
	import { resolve } from '$app/paths';
	import ActorAutocompleteInput from '#lib/components/ActorAutocompleteInput.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import { buildCompareQuery, isActiveNeighbor } from '#lib/compare-urls';
	import { albumHref, artistHref } from '#lib/entity-urls';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const LIST_SEPARATOR = ', ';
</script>

<svelte:head>
	<title>Taste match · FediScrobble</title>
	<meta
		name="description"
		content="Compare music listening history, artist overlap, shared albums, and fresh picks between any two FediScrobble listeners or federated handles."
	/>
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="FediScrobble" />
	<meta property="og:title" content="Taste match · FediScrobble" />
	<meta
		property="og:description"
		content="Compare music listening history, artist overlap, shared albums, and fresh picks between any two FediScrobble listeners or federated handles."
	/>
	<meta property="og:url" content={`${data.publicOrigin}/compare`} />
	<link rel="canonical" href={`${data.publicOrigin}/compare`} />
	<meta property="og:image" content={`${data.publicOrigin}/og-card.png`} />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta
		property="og:image:alt"
		content="FediScrobble — Federated music scrobbling & live listening club"
	/>
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content="Taste match · FediScrobble" />
	<meta
		name="twitter:description"
		content="Compare music listening history, artist overlap, shared albums, and fresh picks between any two FediScrobble listeners or federated handles."
	/>
	<meta name="twitter:image" content={`${data.publicOrigin}/og-card.png`} />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-8">
		<div class="max-w-2xl">
			<h1 class="fs-display">Compare crates with any listener</h1>
			<p class="fs-body mt-2 text-[var(--fs-muted)]">
				Measure artist and album overlap between any two local usernames or federated handles.
			</p>
		</div>

		<form method="GET" action="/compare" class="mt-6 grid items-end gap-3 sm:grid-cols-12">
			<FormField
				id="compare-a"
				label="First listener"
				describedBy={data.errorMessage ? 'compare-error' : undefined}
				invalid={Boolean(data.errorMessage)}
				class="sm:col-span-4"
			>
				{#snippet children({ describedby, invalid })}
					<ActorAutocompleteInput
						id="compare-a"
						name="a"
						required={true}
						value={data.handleA}
						describedBy={describedby}
						{invalid}
						placeholder="e.g. jcrabapple"
					/>
				{/snippet}
			</FormField>
			<FormField
				id="compare-b"
				label="Second listener"
				describedBy={data.errorMessage ? 'compare-error' : undefined}
				invalid={Boolean(data.errorMessage)}
				class="sm:col-span-4"
			>
				{#snippet children({ describedby, invalid })}
					<ActorAutocompleteInput
						id="compare-b"
						name="b"
						required={true}
						value={data.handleB}
						describedBy={describedby}
						{invalid}
						placeholder="e.g. @friend@music.site"
					/>
				{/snippet}
			</FormField>
			<FormField id="compare-period" label="Time window" class="sm:col-span-2">
				<select id="compare-period" name="period" value={data.period} class="fs-input w-full">
					<option value="30d">Last 30 days</option>
					<option value="all">All time</option>
				</select>
			</FormField>
			<button type="submit" class="fs-btn-primary sm:col-span-2">Compare</button>
		</form>

		{#if data.errorMessage}
			<p
				id="compare-error"
				role="alert"
				class="fs-body mt-4 border-t border-[var(--fs-line)] pt-4 text-[var(--fs-danger)]"
			>
				{data.errorMessage}
			</p>
		{/if}
	</section>

	{#if data.comparison}
		<section class="fs-panel mt-8 p-6 sm:p-8">
			<div class="flex flex-wrap items-center justify-between gap-6">
				<div class="flex items-center gap-5">
					<!-- Accessible conic gauge paired with visible tabular percentage -->
					<div
						class="relative flex h-24 w-24 shrink-0 items-center justify-center rounded-full"
						style={`background: conic-gradient(var(--fs-accent) ${data.comparison.score}%, #1d2636 0)`}
						aria-hidden="true"
					>
						<div
							class="flex h-[4.5rem] w-[4.5rem] items-center justify-center rounded-full bg-[var(--fs-surface)]"
						>
							<span class="fs-h2 fs-tabular font-bold text-[var(--fs-ink)]">
								{data.comparison.score}%
							</span>
						</div>
					</div>

					<div>
						<h2 class="fs-h2">
							<span class="fs-tabular text-[var(--fs-accent)]">{data.comparison.score}%</span>
							compatibility · {data.comparison.label}
						</h2>
						<p class="fs-body mt-1 text-[var(--fs-muted)]">
							{data.comparison.period === '30d' ? '30-day window' : 'All-time history'} between
							<strong class="font-semibold text-[var(--fs-ink)]">
								{data.comparison.actorA.displayName || data.comparison.actorA.handle}
							</strong>
							(<span class="fs-tabular">{data.comparison.actorA.totalScrobbles}</span> spins) and
							<strong class="font-semibold text-[var(--fs-ink)]">
								{data.comparison.actorB.displayName || data.comparison.actorB.handle}
							</strong>
							(<span class="fs-tabular">{data.comparison.actorB.totalScrobbles}</span> spins).
						</p>
					</div>
				</div>
			</div>

			<div
				class="mt-8 grid grid-cols-1 gap-10 border-t border-[var(--fs-line)] pt-8 lg:grid-cols-12"
			>
				<div class="min-w-0 lg:col-span-6">
					<div class="mb-4 flex flex-wrap items-baseline justify-between gap-2">
						<h3 class="fs-h2">Shared artists</h3>
						<p class="fs-meta flex items-center gap-3 text-[var(--fs-muted)]">
							<span class="inline-flex items-center gap-1.5">
								<span
									class="inline-block h-2 w-2 rounded-full bg-[var(--fs-accent)]"
									aria-hidden="true"
								></span>
								{data.comparison.actorA.displayName || data.comparison.actorA.handle}
							</span>
							<span class="inline-flex items-center gap-1.5">
								<span
									class="inline-block h-2 w-2 rounded-full bg-[var(--fs-warm)]"
									aria-hidden="true"
								></span>
								{data.comparison.actorB.displayName || data.comparison.actorB.handle}
							</span>
						</p>
					</div>
					{#if data.comparison.sharedArtists.length === 0}
						<p class="fs-body text-[var(--fs-muted)]">No overlapping artists in this window yet.</p>
					{:else}
						<ul class="divide-y divide-[var(--fs-line)]">
							{#each data.comparison.sharedArtists as artist (artist.artistName)}
								{@const total = Math.max(1, artist.playsA + artist.playsB)}
								{@const shareA = Math.round((artist.playsA / total) * 100)}
								<li class="py-3 first:pt-0 last:pb-0">
									<div class="flex items-baseline justify-between gap-3">
										<!-- eslint-disable svelte/no-navigation-without-resolve -->
										<a
											href={artistHref(artist.artistName)}
											class="fs-body fs-link truncate font-semibold text-[var(--fs-ink)]"
										>
											{artist.artistName}
										</a>
										<!-- eslint-enable svelte/no-navigation-without-resolve -->
										<span class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
											<span class="sr-only">
												{data.comparison.actorA.displayName || data.comparison.actorA.handle}:
											</span>
											<span class="text-[var(--fs-accent)]">{artist.playsA}</span>
											<span aria-hidden="true"> / </span>
											<span class="sr-only">
												, {data.comparison.actorB.displayName || data.comparison.actorB.handle}:
											</span>
											<span class="text-[var(--fs-warm)]">{artist.playsB}</span>
											spins
										</span>
									</div>
									<div class="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
										<div class="h-full bg-[var(--fs-accent)]" style={`width: ${shareA}%`}></div>
										<div
											class="h-full bg-[var(--fs-warm)]/85"
											style={`width: ${100 - shareA}%`}
										></div>
									</div>
								</li>
							{/each}
						</ul>
					{/if}
				</div>

				<div class="min-w-0 lg:col-span-6">
					<h3 class="fs-h2 mb-4">
						Fresh picks from {data.comparison.actorB.displayName || data.comparison.actorB.handle}
					</h3>
					{#if data.comparison.recommendationsForA.length === 0}
						<p class="fs-body text-[var(--fs-muted)]">
							No unplayed artist recommendations found in this window.
						</p>
					{:else}
						<ul class="divide-y divide-[var(--fs-line)]">
							{#each data.comparison.recommendationsForA as rec (rec.artistName)}
								<li class="flex items-center justify-between gap-3.5 py-3 first:pt-0 last:pb-0">
									<div class="flex min-w-0 items-center gap-3.5">
										<AlbumArt
											src={rec.coverUrl}
											alt=""
											seed={`${rec.artistName}:${rec.sampleAlbum || ''}`}
											sizeClass="h-11 w-11"
										/>
										<div class="min-w-0">
											<!-- eslint-disable svelte/no-navigation-without-resolve -->
											<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
												<a href={artistHref(rec.artistName)} class="fs-link text-[var(--fs-ink)]">
													{rec.artistName}
												</a>
											</p>
											{#if rec.sampleAlbum}
												<p class="fs-meta truncate text-[var(--fs-muted)]">
													Start with
													<a
														href={albumHref(rec.artistName, rec.sampleAlbum)}
														class="fs-link-muted"
													>
														{rec.sampleAlbum}
													</a>
												</p>
											{/if}
											<!-- eslint-enable svelte/no-navigation-without-resolve -->
										</div>
									</div>
									<span class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-accent)]">
										{rec.playsB}
										{rec.playsB === 1 ? 'spin' : 'spins'}
									</span>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			</div>

			{#if data.comparison.sharedAlbums.length > 0}
				<div class="mt-10 border-t border-[var(--fs-line)] pt-8">
					<h3 class="fs-h2 mb-4">Shared albums</h3>
					<div class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
						{#each data.comparison.sharedAlbums as alb (`${alb.artistName}::${alb.albumName}`)}
							<div class="flex flex-col">
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a href={albumHref(alb.artistName, alb.albumName)} class="flex flex-col">
									<AlbumArt
										src={alb.coverUrl}
										alt=""
										seed={`${alb.artistName}:${alb.albumName}`}
										sizeClass="aspect-square w-full"
										roundedClass="rounded-xl"
									/>
									<span class="fs-body fs-link mt-2 truncate font-semibold text-[var(--fs-ink)]">
										{alb.albumName}
									</span>
								</a>
								<p class="fs-meta truncate text-[var(--fs-muted)]">
									<a href={artistHref(alb.artistName)} class="fs-link-muted">{alb.artistName}</a>
								</p>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								<p class="fs-meta fs-tabular mt-0.5 text-[var(--fs-muted)]">
									<span class="sr-only">
										{data.comparison.actorA.displayName || data.comparison.actorA.handle}:
									</span>
									<span class="text-[var(--fs-accent)]">{alb.playsA}</span>
									<span aria-hidden="true"> / </span>
									<span class="sr-only">
										, {data.comparison.actorB.displayName || data.comparison.actorB.handle}:
									</span>
									<span class="text-[var(--fs-warm)]">{alb.playsB}</span>
									spins
								</p>
							</div>
						{/each}
					</div>
				</div>
			{/if}
		</section>
	{/if}

	{#if data.viewer && data.neighbors}
		<section class="fs-panel mt-8 p-6 sm:p-8">
			<h2 class="fs-h2">Your taste neighbors</h2>
			<p class="fs-body mt-1 text-[var(--fs-muted)]">
				Listeners with the closest public taste profile to
				{data.viewer.displayName}. You can opt out of this panel in
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
				<a href={`${resolve('/settings')}?tab=privacy`} class="fs-link">Settings -&gt; Privacy</a>.
			</p>

			{#if data.neighbors.neighbors.length === 0}
				<p class="fs-body mt-4 text-[var(--fs-muted)]">
					No neighbors yet - keep scrobbling publicly to build a taste profile.
				</p>
			{:else}
				<ul class="mt-4 divide-y divide-[var(--fs-line)]">
					{#each data.neighbors.neighbors as neighbor (neighbor.handle)}
						{@const viewerRef = {
							username: data.viewer.username,
							handle: data.viewer.handle
						}}
						{@const viewerIsA = isActiveNeighbor(data.handleA, viewerRef)}
						{@const viewerIsB = isActiveNeighbor(data.handleB, viewerRef)}
						{@const active =
							(viewerIsA && isActiveNeighbor(data.handleB, neighbor)) ||
							(viewerIsB && isActiveNeighbor(data.handleA, neighbor))}
						{@const compareQuery = buildCompareQuery({
							a: data.viewer.username,
							b: neighbor.username || neighbor.handle,
							period: data.period
						})}
						<li
							class={[
								'flex flex-wrap items-center justify-between gap-3 py-3',
								active && '-mx-3 rounded-lg bg-[var(--fs-accent)]/[0.07] px-3'
							]}
							data-active={active ? 'true' : undefined}
						>
							<div class="min-w-0">
								<p class="fs-body truncate">
									{#if neighbor.username}
										<a
											href={resolve('/users/[identifier]', { identifier: neighbor.username })}
											class="fs-link font-semibold"
										>
											{neighbor.display_name}
										</a>
									{:else}
										<span class="font-semibold text-[var(--fs-ink)]">{neighbor.display_name}</span>
									{/if}
								</p>
								<p class="fs-meta truncate text-[var(--fs-muted)]">
									{neighbor.handle}
									{#if neighbor.shared_artists.length > 0}
										· shares
										<!-- eslint-disable svelte/no-navigation-without-resolve -->
										{#each neighbor.shared_artists as artist, index (artist)}<a
												href={artistHref(artist)}
												class="fs-link-muted"
											>
												{artist}
											</a>{#if index < neighbor.shared_artists.length - 1}{LIST_SEPARATOR}{/if}{/each}
										<!-- eslint-enable svelte/no-navigation-without-resolve -->
									{/if}
								</p>
							</div>
							<div class="flex shrink-0 items-center gap-3">
								<span class="fs-meta fs-tabular text-[var(--fs-muted)]">
									{neighbor.score}% · {neighbor.label}
								</span>
								{#if active}
									<span
										class="inline-flex items-center rounded-full border border-[var(--fs-accent)]/40 bg-[var(--fs-accent)]/12 px-3 py-1 text-[0.8125rem] leading-[1.4] font-medium text-[var(--fs-accent)]"
										aria-current="true"
									>
										Comparing
									</span>
								{:else}
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a
										href={`${resolve('/compare')}?${compareQuery}`}
										aria-label={`Compare taste with ${neighbor.display_name}`}
										class="fs-btn-ghost !py-1.5"
									>
										Compare
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								{/if}
							</div>
						</li>
					{/each}
				</ul>
			{/if}

			{#if data.neighbors.recommendations.length > 0}
				<h3 class="fs-h2 mt-6 text-lg">Recommended by neighbors</h3>
				<ul class="mt-3 divide-y divide-[var(--fs-line)]">
					{#each data.neighbors.recommendations as rec (rec.artist)}
						<li class="flex flex-wrap items-center justify-between gap-3 py-3">
							<div class="min-w-0">
								<p class="fs-body truncate">
									<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
									<a href={artistHref(rec.artist)} class="fs-link">{rec.artist}</a>
								</p>
								<p class="fs-meta truncate text-[var(--fs-muted)]">
									{#if rec.sample_album}
										<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
										<a href={albumHref(rec.artist, rec.sample_album)} class="fs-link-muted">
											{rec.sample_album}
										</a>
										·
									{/if}
									{rec.neighbor_count}
									{rec.neighbor_count === 1 ? 'neighbor' : 'neighbors'} listen
								</p>
							</div>
							<span
								class="fs-meta max-w-full min-w-0 [overflow-wrap:anywhere] text-[var(--fs-muted)]"
							>
								{#each rec.neighbor_refs as ref, index (ref.handle)}{#if ref.username}<a
											href={resolve('/users/[identifier]', { identifier: ref.username })}
											class="fs-link-muted"
										>
											{ref.handle}
										</a>{:else}{ref.handle}{/if}{#if index < rec.neighbor_refs.length - 1}{LIST_SEPARATOR}{/if}{/each}
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}
</main>
