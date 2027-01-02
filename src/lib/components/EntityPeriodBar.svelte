<script lang="ts">
	import { buildEntityViewHref, type EntityScope } from '#lib/entity-urls';
	import { STATS_PERIODS, type StatsPeriod } from '#lib/stats-period';

	interface Props {
		heading: string;
		canonicalPath: string;
		activePeriod: StatsPeriod;
		activeScope?: EntityScope;
		showScopeToggle?: boolean;
	}

	let {
		heading,
		canonicalPath,
		activePeriod,
		activeScope = 'global',
		showScopeToggle = false
	}: Props = $props();
</script>

<div
	class="mt-8 flex flex-wrap items-center justify-between gap-4 border-b border-[var(--fs-line)] pb-1"
>
	<h2 class="fs-h2 pb-2">{heading}</h2>
	<!-- eslint-disable svelte/no-navigation-without-resolve -->
	<div class="flex flex-wrap items-center gap-3 pb-1 sm:gap-4">
		{#if showScopeToggle}
			<nav aria-label="Scope" class="fs-scope-toggle">
				<a
					href={buildEntityViewHref(canonicalPath, activePeriod, 'global', {
						explicitGlobal: true
					})}
					aria-current={activeScope === 'global' ? 'page' : undefined}
					class="fs-scope-option"
				>
					Global
				</a>
				<a
					href={buildEntityViewHref(canonicalPath, activePeriod, 'mine')}
					aria-current={activeScope === 'mine' ? 'page' : undefined}
					class="fs-scope-option"
				>
					My plays
				</a>
			</nav>
		{/if}
		<nav aria-label="Time period" class="flex flex-wrap items-center gap-1">
			{#each STATS_PERIODS as p (p.value)}
				<a
					href={buildEntityViewHref(canonicalPath, p.value, activeScope)}
					aria-current={activePeriod === p.value ? 'page' : undefined}
					class="fs-tab"
				>
					{p.label}
				</a>
			{/each}
		</nav>
	</div>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
</div>
