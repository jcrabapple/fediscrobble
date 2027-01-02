<script lang="ts">
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import EntityHead from '#lib/components/EntityHead.svelte';
	import EntityHero from '#lib/components/EntityHero.svelte';
	import EntityPeriodBar from '#lib/components/EntityPeriodBar.svelte';
	import EntityPersonalSummary from '#lib/components/EntityPersonalSummary.svelte';
	import EntityRecentPlays from '#lib/components/EntityRecentPlays.svelte';
	import EntityTopListeners from '#lib/components/EntityTopListeners.svelte';
	import EntityTopTracks from '#lib/components/EntityTopTracks.svelte';
	import TagEditor from '#lib/components/TagEditor.svelte';
	import { albumHref, artistHref, viewerLibraryEntityHref } from '#lib/entity-urls';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let entity = $derived(data.entity);
	let canonicalPath = $derived(artistHref(entity.artist));
	let externalLinks = $derived(Object.entries(entity.external_urls ?? {}));
	let isPersonalScope = $derived(data.scope === 'mine');
	let viewerPlaysHref = $derived(
		viewerLibraryEntityHref({
			username: data.viewer?.username,
			entityType: 'artist',
			artist: entity.artist
		})
	);
</script>

<EntityHead
	title={`${entity.artist} · FediScrobble`}
	description={entity.bio?.summary ??
		`${entity.artist} — ${entity.stats.total_plays.toLocaleString()} plays from ${entity.stats.total_listeners.toLocaleString()} listeners on FediScrobble.`}
	ogType="music.musician"
	ogDescription={entity.bio?.summary ??
		`${entity.stats.total_plays.toLocaleString()} plays from ${entity.stats.total_listeners.toLocaleString()} listeners.`}
	canonicalUrl={`${data.publicOrigin}${canonicalPath}`}
	imageUrl={entity.image_url ?? `${data.publicOrigin}/og-card.png`}
/>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<EntityHero
		entityType="artist"
		title={entity.artist}
		artistName={entity.artist}
		imageUrl={entity.image_url}
		seed={entity.artist}
		totalPlays={entity.stats.total_plays}
		totalListeners={entity.stats.total_listeners}
		viewerPlays={entity.stats.viewer_plays}
		{viewerPlaysHref}
		tags={entity.tags}
		bio={entity.bio}
		backHref="/listens"
		backLabel="Global listens"
	/>

	<div class="mt-6">
		<TagEditor
			entityType="artist"
			artist={entity.artist}
			initialTags={entity.viewer_tags ?? []}
			signedIn={entity.viewer_tags !== null}
		/>
	</div>

	<EntityPeriodBar
		heading="Catalog & listening ledger"
		{canonicalPath}
		activePeriod={data.period}
		activeScope={data.scope}
		showScopeToggle={Boolean(data.viewer)}
	/>

	<div class="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12">
		<div class="min-w-0 space-y-10 lg:col-span-8">
			<section>
				<h3 class="fs-h2 mb-4">{isPersonalScope ? 'Your top albums' : 'Top albums'}</h3>
				{#if entity.top_albums.length === 0}
					<p class="fs-body text-[var(--fs-muted)]">
						{isPersonalScope
							? 'No personal album plays recorded in this period.'
							: 'No album plays recorded in this period.'}
					</p>
				{:else}
					<div class="grid grid-cols-2 gap-4 sm:grid-cols-3">
						{#each entity.top_albums as alb (alb.release_id)}
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a href={albumHref(alb.artist, alb.album)} class="group flex min-w-0 flex-col">
								<AlbumArt
									src={alb.cover_url}
									alt=""
									seed={`${alb.artist}:${alb.album}`}
									sizeClass="aspect-square w-full"
									roundedClass="rounded-xl"
								/>
								<span
									class="fs-body fs-link mt-2 truncate font-semibold text-[var(--fs-ink)] group-hover:text-[var(--fs-accent)]"
								>
									{alb.album}
								</span>
								<span class="fs-meta fs-tabular text-[var(--fs-muted)]">
									{alb.plays.toLocaleString()}
									{alb.plays === 1 ? 'play' : 'plays'}
									{#if alb.release_year}
										· {alb.release_year}
									{/if}
								</span>
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{/each}
					</div>
				{/if}
			</section>

			<EntityTopTracks
				tracks={entity.top_tracks}
				heading={isPersonalScope ? 'Your top tracks' : 'Top tracks'}
				emptyMessage={isPersonalScope
					? 'No personal track plays recorded in this period.'
					: 'No tracks recorded in this period.'}
			/>

			<EntityRecentPlays
				plays={entity.recent_plays}
				variant="artist"
				heading={isPersonalScope ? 'Your recent plays' : 'Recent plays'}
				emptyMessage={isPersonalScope
					? 'No personal plays in this period.'
					: 'No recent plays in this period.'}
			/>
		</div>

		<aside class="min-w-0 space-y-8 lg:col-span-4">
			{#if isPersonalScope}
				<EntityPersonalSummary
					totalPlays={entity.viewer_summary?.total_plays ?? entity.stats.viewer_plays ?? 0}
					firstPlayed={entity.viewer_summary?.first_played ?? null}
					lastPlayed={entity.viewer_summary?.last_played ?? null}
					libraryHref={viewerPlaysHref}
				/>
			{:else}
				<EntityTopListeners listeners={entity.top_listeners} />
			{/if}

			{#if externalLinks.length > 0 || entity.mbids.artist_mbid}
				<section class="fs-panel p-5">
					<h3 class="fs-h2 mb-3">Links &amp; catalog</h3>
					<ul class="space-y-2">
						{#if entity.mbids.artist_mbid}
							<li>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={`https://musicbrainz.org/artist/${encodeURIComponent(entity.mbids.artist_mbid)}`}
									target="_blank"
									rel="noopener noreferrer"
									class="fs-meta fs-link"
								>
									MusicBrainz artist record
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</li>
						{/if}
						{#each externalLinks.slice(0, 6) as [relType, href] (relType)}
							<li>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									{href}
									target="_blank"
									rel="noopener noreferrer"
									class="fs-meta fs-link capitalize"
								>
									{relType.replace(/_/g, ' ')}
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</li>
						{/each}
					</ul>
				</section>
			{/if}
		</aside>
	</div>
</main>
