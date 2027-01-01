<script lang="ts">
	import { trackHref } from '#lib/entity-urls';

	interface TopTrackItem {
		track: string;
		artist: string;
		normalized_track_key: string;
		plays: number;
	}

	interface Props {
		tracks: TopTrackItem[];
		heading: string;
		emptyMessage: string;
	}

	let { tracks, heading, emptyMessage }: Props = $props();

	let maxTrackPlays = $derived(Math.max(1, tracks[0]?.plays ?? 1));
</script>

<section>
	<h3 class="fs-h2 mb-4">{heading}</h3>
	{#if tracks.length === 0}
		<p class="fs-body text-[var(--fs-muted)]">{emptyMessage}</p>
	{:else}
		<ol class="fs-panel divide-y divide-[var(--fs-line)] p-4">
			{#each tracks as trk, idx (trk.normalized_track_key)}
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
