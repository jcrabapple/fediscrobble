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
	let albumTitle = $derived(entity.album ?? '');
	let canonicalPath = $derived(albumHref(entity.artist, albumTitle));
	let metaLine = $derived(entity.release_year ? `Released ${entity.release_year}` : null);
	let isPersonalScope = $derived(data.scope === 'mine');
	let viewerPlaysHref = $derived(
		viewerLibraryEntityHref({
			username: data.viewer?.username,
			entityType: 'album',
			artist: entity.artist,
			releaseId: entity.release_id
		})
	);
</script>

<EntityHead
	title={`${albumTitle} — ${entity.artist} · FediScrobble`}
	description={entity.bio?.summary ??
		`${albumTitle} by ${entity.artist} — ${entity.stats.total_plays.toLocaleString()} plays on FediScrobble.`}
	ogType="music.album"
	ogDescription={entity.bio?.summary ??
		`${entity.stats.total_plays.toLocaleString()} plays from ${entity.stats.total_listeners.toLocaleString()} listeners.`}
	canonicalUrl={`${data.publicOrigin}${canonicalPath}`}
	imageUrl={entity.cover_url ?? `${data.publicOrigin}/og-card.png`}
/>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<EntityHero
		entityType="album"
		title={albumTitle}
		artistName={entity.artist}
		albumName={albumTitle}
		imageUrl={entity.cover_url}
		seed={`${entity.artist}:${albumTitle}`}
		{metaLine}
		totalPlays={entity.stats.total_plays}
		totalListeners={entity.stats.total_listeners}
		viewerPlays={entity.stats.viewer_plays}
		{viewerPlaysHref}
		tags={entity.tags}
		bio={entity.bio}
		backHref={artistHref(entity.artist)}
		backLabel={entity.artist}
	/>

	<div class="mt-6">
		<TagEditor
			entityType="album"
			artist={entity.artist}
			album={entity.album}
			initialTags={entity.viewer_tags ?? []}
			signedIn={entity.viewer_tags !== null}
		/>
	</div>

	<EntityPeriodBar
		heading="Tracklist & listening ledger"
		{canonicalPath}
		activePeriod={data.period}
		activeScope={data.scope}
		showScopeToggle={Boolean(data.viewer)}
	/>

	<div class="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12">
		<div class="min-w-0 space-y-10 lg:col-span-8">
			<EntityTopTracks
				tracks={entity.top_tracks}
				heading={isPersonalScope ? 'Your most played tracks' : 'Most played tracks'}
				emptyMessage={isPersonalScope
					? 'No personal track plays recorded in this period.'
					: 'No track plays recorded in this period.'}
			/>

			<EntityRecentPlays
				plays={entity.recent_plays}
				variant="album"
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

			{#if data.otherAlbums.length > 0}
				<section>
					<h3 class="fs-h2 mb-4">More from {entity.artist}</h3>
					<ul class="fs-panel divide-y divide-[var(--fs-line)]">
						{#each data.otherAlbums as other (other.release_id)}
							<li>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={albumHref(other.artist, other.album)}
									class="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--fs-surface-raised)]"
								>
									<div class="flex min-w-0 items-center gap-3">
										<AlbumArt
											src={other.cover_url}
											alt=""
											seed={`${other.artist}:${other.album}`}
											sizeClass="h-10 w-10"
										/>
										<span class="fs-body fs-link truncate">{other.album}</span>
									</div>
									<span class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
										{other.plays.toLocaleString()}
									</span>
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</li>
						{/each}
					</ul>
				</section>
			{/if}

			{#if entity.mbids.release_mbid || entity.mbids.release_group_mbid}
				<section class="fs-panel p-5">
					<h3 class="fs-h2 mb-3">Release catalog</h3>
					<dl class="fs-meta space-y-2 text-[var(--fs-muted)]">
						{#if entity.mbids.release_mbid}
							<div>
								<dt>Release MBID</dt>
								<dd class="font-mono break-all text-[var(--fs-ink)]">
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a
										href={`https://musicbrainz.org/release/${encodeURIComponent(entity.mbids.release_mbid)}`}
										target="_blank"
										rel="noopener noreferrer"
										class="fs-link"
									>
										{entity.mbids.release_mbid}
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								</dd>
							</div>
						{/if}
						{#if entity.mbids.release_group_mbid}
							<div>
								<dt>Release group MBID</dt>
								<dd class="font-mono break-all text-[var(--fs-ink)]">
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a
										href={`https://musicbrainz.org/release-group/${encodeURIComponent(entity.mbids.release_group_mbid)}`}
										target="_blank"
										rel="noopener noreferrer"
										class="fs-link"
									>
										{entity.mbids.release_group_mbid}
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								</dd>
							</div>
						{/if}
					</dl>
				</section>
			{/if}
		</aside>
	</div>
</main>
