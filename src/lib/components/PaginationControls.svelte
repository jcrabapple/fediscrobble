<script lang="ts">
	interface Props {
		currentPage: number;
		totalPages: number;
		prevHref?: string | null;
		nextHref?: string | null;
		label?: string;
		prevLabel?: string;
		nextLabel?: string;
		class?: string;
	}

	let {
		currentPage,
		totalPages,
		prevHref = null,
		nextHref = null,
		label = 'Pagination',
		prevLabel = 'Previous',
		nextLabel = 'Next',
		class: className = ''
	}: Props = $props();
</script>

{#if totalPages > 1}
	<nav aria-label={label} class="flex items-center justify-between gap-4 {className}">
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		{#if prevHref}
			<a href={prevHref} class="fs-btn-ghost">
				<span aria-hidden="true">←</span>
				{prevLabel}
			</a>
		{:else}
			<button type="button" disabled class="fs-btn-ghost">
				<span aria-hidden="true">←</span>
				{prevLabel}
			</button>
		{/if}

		<p class="fs-meta fs-tabular text-[var(--fs-muted)]">
			Page {currentPage} of {totalPages}
		</p>

		{#if nextHref}
			<a href={nextHref} class="fs-btn-ghost">
				{nextLabel}
				<span aria-hidden="true">→</span>
			</a>
		{:else}
			<button type="button" disabled class="fs-btn-ghost">
				{nextLabel}
				<span aria-hidden="true">→</span>
			</button>
		{/if}
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</nav>
{/if}
