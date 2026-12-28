<script lang="ts">
	import { resolve } from '$app/paths';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import EntityHero from '#lib/components/EntityHero.svelte';
	import TagEditor from '#lib/components/TagEditor.svelte';
	import {
		albumHref,
		artistHref,
		formatRelativeTime,
		formatUtcTimestamp,
		listenPermalinkHref,
		trackHref
	} from '#lib/entity-urls';
	import { STATS_PERIODS } from '#lib/stats-period';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let entity = $derived(data.entity);
	let albumTitle = $derived(entity.album ?? '');
	let maxTrackPlays = $derived(Math.max(1, entity.top_tracks[0]?.plays ?? 1));
	let canonicalPath = $derived(albumHref(entity.artist, albumTitle));
	let metaLine = $derived(entity.release_year ? `Released ${entity.release_year}` : null);
</script>

<svelte:head>
	<title>{albumTitle} — {entity.artist} · FediScrobble</title>
	<meta
		name="description"
		content={entity.bio?.summary ??
			`${albumTitle} by ${entity.artist} — ${entity.stats.total_plays.toLocaleString()} plays on FediScrobble.`}
	/>
	<meta property="og:type" content="music.album" />
	<meta property="og:title" content={`${albumTitle} — ${entity.artist} · FediScrobble`} />
	<meta
		property="og:description"
		content={entity.bio?.summary ??
			`${entity.stats.total_plays.toLocaleString()} plays from ${entity.stats.total_listeners.toLocaleString()} listeners.`}
	/>
	<meta property="og:url" content={`${data.publicOrigin}${canonicalPath}`} />
	<meta property="og:image" content={entity.cover_url ?? `${data.publicOrigin}/og-card.png`} />
</svelte:head>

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

	<div
		class="mt-8 flex flex-wrap items-center justify-between gap-4 border-b border-[var(--fs-line)] pb-1"
	>
		<h2 class="fs-h2 pb-2">Tracklist &amp; listening ledger</h2>
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<nav aria-label="Time period" class="flex flex-wrap items-center gap-1">
			{#each STATS_PERIODS as p (p.value)}
				<a
					href={`${canonicalPath}?period=${p.value}`}
					aria-current={data.period === p.value ? 'page' : undefined}
					class="fs-tab"
				>
					{p.label}
				</a>
			{/each}
		</nav>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</div>

	<div class="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12">
		<div class="min-w-0 space-y-10 lg:col-span-8">
			<section>
				<h3 class="fs-h2 mb-4">Most played tracks</h3>
				{#if entity.top_tracks.length === 0}
					<p class="fs-body text-[var(--fs-muted)]">No track plays recorded in this period.</p>
				{:else}
					<ol class="fs-panel divide-y divide-[var(--fs-line)] p-4">
						{#each entity.top_tracks as trk, idx (trk.normalized_track_key)}
							{@const pct = Math.max(8, Math.round((trk.plays / maxTrackPlays) * 100))}
							<li class="py-2.5 first:pt-0 last:pb-0">
								<div class="flex items-baseline justify-between gap-3">
									<div class="flex min-w-0 items-baseline gap-2.5">
										<span class="fs-meta fs-tabular w-5 shrink-0 text-[var(--fs-muted)]">
											{idx + 1}.
										</span>
										<!-- eslint-disable svelte/no-navigation-without-resolve -->
										<a href={trackHref(trk.artist, trk.track)} class="fs-body fs-link truncate">
											{trk.track}
										</a>
										<!-- eslint-enable svelte/no-navigation-without-resolve -->
									</div>
									<span class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-accent)]">
										{trk.plays.toLocaleString()}
										{trk.plays === 1 ? 'play' : 'plays'}
									</span>
								</div>
								<div class="mt-1.5 ml-7 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
									<div
										class="fs-progress-bar-fill h-full rounded-full bg-[var(--fs-accent)]/75"
										style={`width: ${pct}%`}
									></div>
								</div>
							</li>
						{/each}
					</ol>
				{/if}
			</section>

			<section>
				<h3 class="fs-h2 mb-4">Recent plays</h3>
				{#if entity.recent_plays.length === 0}
					<p class="fs-body text-[var(--fs-muted)]">No recent plays in this period.</p>
				{:else}
					<ul class="fs-panel divide-y divide-[var(--fs-line)]">
						{#each entity.recent_plays as play (play.id)}
							<li
								class="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
							>
								<div class="min-w-0">
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
										<a
											href={trackHref(play.artist, play.track)}
											class="fs-link text-[var(--fs-ink)]"
										>
											{play.track}
										</a>
									</p>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
									<p class="fs-meta truncate text-[var(--fs-muted)]">
										{#if play.actor.username}
											<a
												href={resolve('/users/[identifier]', {
													identifier: play.actor.username
												})}
												class="fs-link"
											>
												{play.actor.display_name}
											</a>
										{:else}
											<span>{play.actor.display_name}</span>
										{/if}
									</p>
								</div>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={listenPermalinkHref({
										id: play.id,
										username: play.actor.username,
										actorHandle: play.actor.handle
									})}
									title={formatUtcTimestamp(play.listened_at)}
									class="fs-meta fs-link-muted fs-tabular shrink-0"
								>
									<time datetime={play.listened_at}>
										{formatRelativeTime(play.listened_at)}
									</time>
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		</div>

		<aside class="min-w-0 space-y-8 lg:col-span-4">
			<section>
				<h3 class="fs-h2 mb-4">Top listeners</h3>
				{#if entity.top_listeners.length === 0}
					<p class="fs-body text-[var(--fs-muted)]">No listeners in this period.</p>
				{:else}
					<ol class="fs-panel divide-y divide-[var(--fs-line)]">
						{#each entity.top_listeners as listener (listener.handle)}
							<li class="flex items-center justify-between gap-3 px-4 py-3">
								<div class="flex min-w-0 items-center gap-3">
									{#if listener.avatar_url}
										<img
											src={listener.avatar_url}
											alt=""
											class="h-8 w-8 shrink-0 rounded-full object-cover"
										/>
									{:else}
										<span
											aria-hidden="true"
											class="fs-meta inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/18 font-semibold text-[var(--fs-accent)]"
										>
											{(listener.display_name || listener.handle).slice(0, 1).toUpperCase()}
										</span>
									{/if}
									<div class="min-w-0">
										{#if listener.username}
											<a
												href={resolve('/users/[identifier]', { identifier: listener.username })}
												class="fs-body fs-link block truncate"
											>
												{listener.display_name}
											</a>
										{:else}
											<p class="fs-body truncate font-medium text-[var(--fs-ink)]">
												{listener.display_name}
											</p>
										{/if}
										<p class="fs-meta truncate text-[var(--fs-muted)]">{listener.handle}</p>
									</div>
								</div>
								<span class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-accent)]">
									{listener.plays.toLocaleString()}
								</span>
							</li>
						{/each}
					</ol>
				{/if}
			</section>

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
