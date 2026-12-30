<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { announcePolite } from '#lib/announcer.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import EntityHero from '#lib/components/EntityHero.svelte';
	import ObsessionModal from '#lib/components/ObsessionModal.svelte';
	import TagEditor from '#lib/components/TagEditor.svelte';
	import {
		albumHref,
		artistHref,
		formatRelativeTime,
		formatUtcTimestamp,
		listenPermalinkHref,
		trackHref
	} from '#lib/entity-urls';
	import { isSameObsessionTrack, type ObsessionView } from '#lib/obsession';
	import { STATS_PERIODS } from '#lib/stats-period';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let entity = $derived(data.entity);
	let trackTitle = $derived(entity.track ?? '');
	let loveBusy = $state(false);
	let obsessionModalOpen = $state(false);
	let obsessionTriggerEl = $state<HTMLButtonElement | null>(null);
	let viewerObsessionOverride = $state<ObsessionView | null | undefined>(undefined);
	let obsessionBanner = $state<string | null>(null);
	let canonicalPath = $derived(trackHref(entity.artist, trackTitle));
	let lastCanonicalPath: string | null = null;
	$effect(() => {
		if (lastCanonicalPath !== canonicalPath) {
			lastCanonicalPath = canonicalPath;
			viewerObsessionOverride = undefined;
			obsessionModalOpen = false;
			obsessionBanner = null;
		}
	});

	let activeViewerObsession = $derived<ObsessionView | null>(
		viewerObsessionOverride !== undefined ? viewerObsessionOverride : data.viewerObsession
	);
	let isTrackObsession = $derived(
		isSameObsessionTrack(activeViewerObsession, { artist: entity.artist, track: trackTitle })
	);

	async function handleObsessionSaved(saved: ObsessionView) {
		viewerObsessionOverride = saved;
		obsessionBanner = `Set ${saved.track} as your current obsession for 7 days.`;
		try {
			await invalidateAll();
			viewerObsessionOverride = undefined;
		} catch {
			// Keep optimistic override until next refresh
		}
	}

	async function handleObsessionCleared() {
		viewerObsessionOverride = null;
		obsessionBanner = 'Ended your current obsession.';
		try {
			await invalidateAll();
			viewerObsessionOverride = undefined;
		} catch {
			// Keep optimistic override until next refresh
		}
	}

	function formatDuration(ms: number | null): string | null {
		if (!ms || ms <= 0) return null;
		const totalSec = Math.round(ms / 1000);
		const mins = Math.floor(totalSec / 60);
		const secs = totalSec % 60;
		return `${mins}:${String(secs).padStart(2, '0')}`;
	}

	let metaLine = $derived.by(() => {
		const parts: string[] = [];
		const dur = formatDuration(entity.duration_ms);
		if (dur) parts.push(dur);
		if (entity.release_year) parts.push(String(entity.release_year));
		return parts.length > 0 ? parts.join(' · ') : null;
	});
</script>

<svelte:head>
	<title>{trackTitle} — {entity.artist} · FediScrobble</title>
	<meta
		name="description"
		content={entity.bio?.summary ??
			`${trackTitle} by ${entity.artist} — ${entity.stats.total_plays.toLocaleString()} plays on FediScrobble.`}
	/>
	<meta property="og:type" content="music.song" />
	<meta property="og:title" content={`${trackTitle} — ${entity.artist} · FediScrobble`} />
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
		entityType="track"
		title={trackTitle}
		artistName={entity.artist}
		albumName={entity.album}
		imageUrl={entity.cover_url}
		seed={`${entity.artist}:${entity.album || trackTitle}`}
		{metaLine}
		totalPlays={entity.stats.total_plays}
		totalListeners={entity.stats.total_listeners}
		viewerPlays={entity.stats.viewer_plays}
		loveCount={entity.stats.love_count ?? 0}
		tags={entity.tags}
		bio={entity.bio}
		backHref={entity.album ? albumHref(entity.artist, entity.album) : artistHref(entity.artist)}
		backLabel={entity.album ? entity.album : entity.artist}
	>
		{#snippet actions()}
			{#if data.isSignedIn}
				{@const isLoved = Boolean(entity.stats.viewer_loved)}
				<form
					method="POST"
					action="?/toggleLove"
					use:enhance={() => {
						loveBusy = true;
						return async ({ result, update }) => {
							try {
								await update({ reset: false });
								if (result.type === 'success') {
									const nextLoved = Boolean(
										(result.data as { loved?: boolean } | undefined)?.loved
									);
									announcePolite(
										nextLoved
											? `Loved ${trackTitle} by ${entity.artist}.`
											: `Removed ${trackTitle} from loved tracks.`
									);
								}
							} finally {
								loveBusy = false;
							}
						};
					}}
				>
					<input type="hidden" name="score" value={isLoved ? '0' : '1'} />
					<ActionButton
						type="submit"
						pending={loveBusy}
						pendingLabel="Saving…"
						aria-pressed={isLoved}
						class={isLoved ? 'fs-btn-ghost' : 'fs-btn-primary'}
					>
						<span aria-hidden="true">{isLoved ? '♥' : '♡'}</span>
						<span>{isLoved ? 'Loved' : 'Love track'}</span>
					</ActionButton>
				</form>
				<button
					bind:this={obsessionTriggerEl}
					type="button"
					aria-pressed={isTrackObsession}
					onclick={() => {
						obsessionBanner = null;
						obsessionModalOpen = true;
					}}
					class="fs-btn-ghost"
				>
					<span aria-hidden="true" class={isTrackObsession ? 'text-[var(--fs-gold)]' : ''}>
						{isTrackObsession ? '★' : '☆'}
					</span>
					<span>{isTrackObsession ? 'Current obsession' : 'Set as obsession'}</span>
				</button>
			{/if}
		{/snippet}
	</EntityHero>

	{#if obsessionBanner}
		<div
			role="status"
			class="fs-meta mt-4 rounded-xl border border-[var(--fs-accent)]/40 bg-[var(--fs-surface)] px-4 py-2.5 text-[var(--fs-accent)]"
		>
			{obsessionBanner}
		</div>
	{/if}

	{#if data.isSignedIn}
		<ObsessionModal
			open={obsessionModalOpen}
			track={{
				artist: entity.artist,
				track: trackTitle,
				album: entity.album,
				recordingMbid: entity.mbids.recording_mbid,
				coverUrl: entity.cover_url
			}}
			currentObsession={activeViewerObsession}
			defaultVisibility={data.defaultVisibility}
			triggerEl={obsessionTriggerEl}
			onclose={() => {
				obsessionModalOpen = false;
			}}
			onsaved={handleObsessionSaved}
			oncleared={handleObsessionCleared}
		/>
	{/if}

	<div class="mt-6">
		<TagEditor
			entityType="track"
			artist={entity.artist}
			track={trackTitle}
			initialTags={entity.viewer_tags ?? []}
			signedIn={entity.viewer_tags !== null}
		/>
	</div>

	<div
		class="mt-8 flex flex-wrap items-center justify-between gap-4 border-b border-[var(--fs-line)] pb-1"
	>
		<h2 class="fs-h2 pb-2">Listening ledger</h2>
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
		<div class="min-w-0 lg:col-span-8">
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
								<div class="flex min-w-0 items-center gap-3.5">
									<AlbumArt
										src={play.cover_url}
										alt=""
										seed={`${play.artist}:${play.album || play.track}`}
										sizeClass="h-11 w-11"
									/>
									<div class="min-w-0">
										<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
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
										{#if play.album}
											<!-- eslint-disable svelte/no-navigation-without-resolve -->
											<p class="fs-meta truncate text-[var(--fs-muted)]">
												on
												<a href={albumHref(play.artist, play.album)} class="fs-link-muted">
													{play.album}
												</a>
											</p>
											<!-- eslint-enable svelte/no-navigation-without-resolve -->
										{/if}
									</div>
								</div>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={listenPermalinkHref({
										id: play.id,
										username: play.actor.username,
										actorHandle: play.actor.handle
									})}
									title={formatUtcTimestamp(play.listened_at)}
									class="fs-meta fs-link-muted fs-tabular shrink-0 pl-[3.625rem] sm:pl-0"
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

			{#if entity.album}
				<section class="fs-panel p-5">
					<h3 class="fs-h2 mb-3">Appears on</h3>
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a href={albumHref(entity.artist, entity.album)} class="flex items-center gap-3.5">
						<AlbumArt
							src={entity.cover_url}
							alt=""
							seed={`${entity.artist}:${entity.album}`}
							sizeClass="h-14 w-14"
						/>
						<div class="min-w-0">
							<p class="fs-body fs-link truncate">{entity.album}</p>
							<p class="fs-meta truncate text-[var(--fs-muted)]">{entity.artist}</p>
						</div>
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</section>
			{/if}

			{#if entity.mbids.recording_mbid || entity.mbids.release_mbid || entity.isrc}
				<section class="fs-panel p-5">
					<h3 class="fs-h2 mb-3">Recording identifiers</h3>
					<dl class="fs-meta space-y-2 text-[var(--fs-muted)]">
						{#if entity.mbids.recording_mbid}
							<div>
								<dt>Recording MBID</dt>
								<dd class="font-mono break-all text-[var(--fs-ink)]">
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a
										href={`https://musicbrainz.org/recording/${encodeURIComponent(entity.mbids.recording_mbid)}`}
										target="_blank"
										rel="noopener noreferrer"
										class="fs-link"
									>
										{entity.mbids.recording_mbid}
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								</dd>
							</div>
						{/if}
						{#if entity.isrc}
							<div>
								<dt>ISRC</dt>
								<dd class="font-mono text-[var(--fs-ink)]">{entity.isrc}</dd>
							</div>
						{/if}
					</dl>
				</section>
			{/if}
		</aside>
	</div>
</main>
