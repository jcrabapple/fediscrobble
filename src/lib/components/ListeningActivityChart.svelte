<script lang="ts">
	import {
		selectActivityAxisTicks,
		type ActivityBucket,
		type ListeningActivitySummary
	} from '#lib/listening-activity';

	interface Props {
		activity: ListeningActivitySummary;
		activeFrom: string;
		activeTo: string;
		buildBucketHref: (bucket: ActivityBucket) => string;
	}

	let { activity, activeFrom, activeTo, buildBucketHref }: Props = $props();

	let hoveredKey = $state<string | null>(null);

	let maxCount = $derived(Math.max(1, activity.maxBucketCount));
	let axisTicks = $derived(selectActivityAxisTicks(activity.buckets, 5));

	function isBucketActive(bucket: ActivityBucket): boolean {
		return Boolean(
			activeFrom && activeTo && activeFrom === bucket.fromDate && activeTo === bucket.toDate
		);
	}

	function formatAverage(avg: number): string {
		if (!Number.isFinite(avg) || avg <= 0) return '0';
		return Number.isInteger(avg) ? avg.toLocaleString() : avg.toFixed(1);
	}

	function tooltipAlignClass(index: number, total: number): string {
		if (total <= 1) return 'left-1/2 -translate-x-1/2';
		const ratio = index / (total - 1);
		if (ratio < 0.18) return 'left-0';
		if (ratio > 0.82) return 'right-0';
		return 'left-1/2 -translate-x-1/2';
	}

	function barHeightStyle(count: number): string {
		if (count <= 0) return 'height: 3px';
		const pct = Math.max(6, Math.round((count / maxCount) * 100));
		return `height: ${pct}%`;
	}
</script>

<div class="fs-panel mt-6 p-5 sm:p-6">
	<div class="mb-5 flex flex-wrap items-baseline justify-between gap-2">
		<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Listening activity</h3>
		<p class="fs-meta fs-tabular text-[var(--fs-muted)]">
			<span class="font-semibold text-[var(--fs-ink)]">
				{activity.totalSpins.toLocaleString()}
			</span>
			{activity.totalSpins === 1 ? 'spin' : 'spins'}
			{#if activity.buckets.length > 0}
				<span> · </span>
				<span class="font-semibold text-[var(--fs-ink)]">
					{formatAverage(activity.averagePerBucket)}
				</span>
				<span> avg / {activity.unitLabel}</span>
			{/if}
		</p>
	</div>

	{#if activity.totalSpins === 0 || activity.buckets.length === 0}
		<p class="fs-body py-8 text-center text-[var(--fs-muted)]">
			No listening activity recorded in this period yet.
		</p>
	{:else}
		<div class="relative pt-10">
			<ol
				aria-label={`Listening activity by ${activity.unitLabel}`}
				class="flex h-40 items-end gap-1 sm:gap-1.5"
			>
				{#each activity.buckets as bucket, i (bucket.key)}
					{@const active = isBucketActive(bucket)}
					{@const showTooltip = hoveredKey === bucket.key || (!hoveredKey && active)}
					<li class="relative flex h-full min-w-0 flex-1 items-end">
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a
							href={buildBucketHref(bucket)}
							aria-current={active ? 'true' : undefined}
							aria-label={`${bucket.label}: ${bucket.count.toLocaleString()} ${bucket.count === 1 ? 'spin' : 'spins'}. Filter recent spins to ${bucket.label}`}
							onmouseenter={() => {
								hoveredKey = bucket.key;
							}}
							onmouseleave={() => {
								if (hoveredKey === bucket.key) hoveredKey = null;
							}}
							onfocus={() => {
								hoveredKey = bucket.key;
							}}
							onblur={() => {
								if (hoveredKey === bucket.key) hoveredKey = null;
							}}
							class="group relative flex h-full w-full items-end rounded-t focus-visible:z-10"
						>
							{#if showTooltip}
								<span
									aria-hidden="true"
									class={`pointer-events-none absolute -top-9 z-20 rounded-lg border border-[var(--fs-control-border)] bg-[var(--fs-surface-raised)] px-2.5 py-1 text-xs font-medium whitespace-nowrap text-[var(--fs-ink)] shadow-lg ${tooltipAlignClass(i, activity.buckets.length)}`}
								>
									<span class="fs-tabular">
										{bucket.label} · {bucket.count.toLocaleString()}
										{bucket.count === 1 ? 'spin' : 'spins'}
									</span>
									<span class="text-[var(--fs-muted)]">
										· {active ? 'Active filter' : 'Click to filter spins'}
									</span>
								</span>
							{/if}
							<span
								aria-hidden="true"
								data-active={active ? 'true' : 'false'}
								data-empty={bucket.count === 0 ? 'true' : 'false'}
								class={`fs-activity-bar block w-full rounded-t transition-colors duration-150 ${
									active
										? 'bg-[var(--fs-accent)] ring-2 ring-[var(--fs-accent)]/40'
										: bucket.count > 0
											? 'bg-[var(--fs-accent)]/70 group-hover:bg-[var(--fs-accent)] group-focus-visible:bg-[var(--fs-accent)]'
											: 'bg-[var(--fs-line)] group-hover:bg-[var(--fs-accent)]/40 group-focus-visible:bg-[var(--fs-accent)]/40'
								}`}
								style={barHeightStyle(bucket.count)}
							></span>
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</li>
				{/each}
			</ol>

			{#if axisTicks.length > 0}
				<div
					aria-hidden="true"
					class="fs-meta fs-tabular mt-2 flex items-center justify-between gap-2 border-t border-[var(--fs-line)] pt-2 text-[var(--fs-muted)]"
				>
					{#each axisTicks as tick, idx (`${idx}:${tick}`)}
						<span class="truncate">{tick}</span>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</div>
