<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import ObsessionCard from '#lib/components/ObsessionCard.svelte';
	import ProfileSubpageHeader from '#lib/components/ProfileSubpageHeader.svelte';
	import { albumHref, artistHref, trackHref } from '#lib/entity-urls';
	import {
		formatObsessionDateRange,
		formatObsessionVisibility,
		type ObsessionView
	} from '#lib/obsession';
	import { getProfileBasePath } from '#lib/profile-navigation';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let endedActive = $state<ObsessionView | null>(null);
	let statusMessage = $state<string | null>(null);
	let lastProfileId: string | null = null;
	$effect(() => {
		if (lastProfileId !== data.profile.actorId) {
			lastProfileId = data.profile.actorId;
			endedActive = null;
			statusMessage = null;
		}
	});

	let profileBasePath = $derived(getProfileBasePath(page.url.pathname, data.profile));

	let displayName = $derived(data.profile.displayName || data.profile.username);

	let activeObsession = $derived<ObsessionView | null>(
		data.active && data.active.id !== endedActive?.id ? data.active : null
	);

	let historyItems = $derived.by<ObsessionView[]>(() => {
		if (!endedActive) return data.history;
		const alreadyInServerHistory = data.history.some((item) => item.id === endedActive?.id);
		if (alreadyInServerHistory) return data.history;
		return [
			{
				...endedActive,
				active: false,
				ended_at: new Date().toISOString()
			},
			...data.history
		];
	});

	async function handleObsessionEnded(ended: ObsessionView) {
		endedActive = ended;
		statusMessage = `Ended obsession for ${ended.track} by ${ended.artist}.`;
		try {
			await invalidateAll();
			endedActive = null;
		} catch {
			// Keep optimistic ended state until the next reload
		}
	}
</script>

<svelte:head>
	<title>Obsessions — {displayName} · FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-4xl px-4 pt-6 pb-14 sm:px-6">
	<ProfileSubpageHeader
		profile={data.profile}
		basePath={profileBasePath}
		activeSection="obsessions"
		heading="Obsessions"
		subtitle={data.profile.summary || undefined}
	/>

	{#if statusMessage}
		<div
			role="status"
			class="fs-meta mb-6 rounded-xl border border-[var(--fs-accent)]/40 bg-[var(--fs-surface)] px-4 py-2.5 text-[var(--fs-accent)]"
		>
			{statusMessage}
		</div>
	{/if}

	{#if activeObsession}
		<div class="mb-10">
			<ObsessionCard
				obsession={activeObsession}
				isOwner={data.isOwner}
				historyHref={historyItems.length > 0 ? '#obsession-history' : null}
				onended={handleObsessionEnded}
			/>
		</div>
	{/if}

	<section aria-labelledby="history-heading" id="obsession-history">
		<div class="mb-3 flex flex-wrap items-baseline justify-between gap-2">
			<h2 id="history-heading" class="fs-h2">Obsession history</h2>
			<span class="fs-meta fs-tabular text-[var(--fs-muted)]">
				{`${historyItems.length.toLocaleString()} ${historyItems.length === 1 ? 'past obsession' : 'past obsessions'}`}
			</span>
		</div>

		{#if historyItems.length === 0}
			<div class="fs-panel p-6">
				<p class="fs-body text-[var(--fs-muted)]">
					{#if activeObsession}
						No past obsessions yet. Previous obsessions will appear here once a 7-day timer finishes
						or you switch to a new track.
					{:else if data.isOwner}
						You have not set any track obsessions yet. Open any track page or single listen and
						choose <strong class="font-semibold text-[var(--fs-ink)]">Set as obsession</strong> to pin
						a favorite for 7 days.
					{:else}
						{displayName} has no visible obsessions yet.
					{/if}
				</p>
				<div class="mt-4">
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a href={profileBasePath} class="fs-link fs-meta font-semibold">
						{data.isOwner ? 'Browse your recent spins' : `Return to ${displayName}'s profile`}
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</div>
			</div>
		{:else}
			<ul class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each historyItems as item (item.id)}
					{@const timing = formatObsessionDateRange(
						item.started_at,
						item.expires_at,
						item.ended_at
					)}
					<li
						class="flex flex-col justify-between gap-3 px-4 py-4 transition-colors hover:bg-[var(--fs-surface-raised)]/40 sm:flex-row sm:items-center sm:gap-4"
					>
						<div class="flex min-w-0 items-center gap-3.5">
							<AlbumArt
								src={item.cover_url ?? null}
								alt=""
								seed={`${item.artist}:${item.album || item.track}`}
								sizeClass="h-11 w-11"
							/>
							<div class="min-w-0 flex-1">
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
									<a
										href={trackHref(item.artist, item.track)}
										class="fs-body fs-link font-semibold text-[var(--fs-ink)] hover:text-[var(--fs-accent)]"
									>
										{item.track}
									</a>
									<a href={artistHref(item.artist)} class="fs-meta fs-link-muted">
										{item.artist}
									</a>
									{#if item.album}
										<span class="fs-meta text-[var(--fs-muted)]" aria-hidden="true">·</span>
										<a href={albumHref(item.artist, item.album)} class="fs-meta fs-link-muted">
											{item.album}
										</a>
									{/if}
								</div>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->

								{#if item.reason}
									<p class="fs-meta mt-0.5 text-[var(--fs-muted)] italic">“{item.reason}”</p>
								{/if}

								{#if item.visibility !== 'public'}
									<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
										{formatObsessionVisibility(item.visibility)}
									</p>
								{/if}
							</div>
						</div>

						<div class="shrink-0 pl-[3.625rem] sm:pl-0 sm:text-right">
							<p class="fs-meta fs-tabular text-[var(--fs-muted)]">
								{timing.dateRange} · {timing.durationLabel}
							</p>
							<p
								class="fs-meta mt-0.5 font-medium {timing.endedEarly
									? 'text-[var(--fs-muted)]'
									: 'text-[var(--fs-accent)]'}"
							>
								{timing.endedEarly ? 'Ended early' : 'Completed'}
							</p>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</main>
