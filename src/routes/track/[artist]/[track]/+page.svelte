<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { announcePolite } from '#lib/announcer.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import EntityHead from '#lib/components/EntityHead.svelte';
	import EntityHero from '#lib/components/EntityHero.svelte';
	import EntityPeriodBar from '#lib/components/EntityPeriodBar.svelte';
	import EntityPersonalSummary from '#lib/components/EntityPersonalSummary.svelte';
	import EntityRecentPlays from '#lib/components/EntityRecentPlays.svelte';
	import EntityTopListeners from '#lib/components/EntityTopListeners.svelte';
	import ObsessionModal from '#lib/components/ObsessionModal.svelte';
	import TagEditor from '#lib/components/TagEditor.svelte';
	import { albumHref, artistHref, trackHref, viewerLibraryEntityHref } from '#lib/entity-urls';
	import { isSameObsessionTrack, type ObsessionView } from '#lib/obsession';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let entity = $derived(data.entity);
	let trackTitle = $derived(entity.track ?? '');
	let isPersonalScope = $derived(data.scope === 'mine');
	let viewerPlaysHref = $derived(
		viewerLibraryEntityHref({
			username: data.viewer?.username,
			entityType: 'track',
			artist: entity.artist,
			normalizedTrackKey: entity.normalized_track_key
		})
	);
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

<EntityHead
	title={`${trackTitle} — ${entity.artist} · FediScrobble`}
	description={entity.bio?.summary ??
		`${trackTitle} by ${entity.artist} — ${entity.stats.total_plays.toLocaleString()} plays on FediScrobble.`}
	ogType="music.song"
	ogDescription={entity.bio?.summary ??
		`${entity.stats.total_plays.toLocaleString()} plays from ${entity.stats.total_listeners.toLocaleString()} listeners.`}
	canonicalUrl={`${data.publicOrigin}${canonicalPath}`}
	imageUrl={entity.cover_url ?? `${data.publicOrigin}/og-card.png`}
/>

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
		{viewerPlaysHref}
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

	<EntityPeriodBar
		heading="Listening ledger"
		{canonicalPath}
		activePeriod={data.period}
		activeScope={data.scope}
		showScopeToggle={Boolean(data.viewer)}
	/>

	<div class="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12">
		<div class="min-w-0 lg:col-span-8">
			<EntityRecentPlays
				plays={entity.recent_plays}
				variant="track"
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
