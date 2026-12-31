<script lang="ts">
	import { STATS_PERIODS, type StatsPeriod } from '#lib/stats-period';

	interface Props {
		heading: string;
		canonicalPath: string;
		activePeriod: StatsPeriod;
	}

	let { heading, canonicalPath, activePeriod }: Props = $props();
</script>

<div
	class="mt-8 flex flex-wrap items-center justify-between gap-4 border-b border-[var(--fs-line)] pb-1"
>
	<h2 class="fs-h2 pb-2">{heading}</h2>
	<!-- eslint-disable svelte/no-navigation-without-resolve -->
	<nav aria-label="Time period" class="flex flex-wrap items-center gap-1">
		{#each STATS_PERIODS as p (p.value)}
			<a
				href={`${canonicalPath}?period=${p.value}`}
				aria-current={activePeriod === p.value ? 'page' : undefined}
				class="fs-tab"
			>
				{p.label}
			</a>
		{/each}
	</nav>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
</div>
