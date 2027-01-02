<script lang="ts">
	import { formatRelativeTime, formatUtcTimestamp } from '#lib/entity-urls';

	interface Props {
		totalPlays: number;
		firstPlayed?: string | null;
		lastPlayed?: string | null;
		libraryHref?: string | null;
	}

	let { totalPlays, firstPlayed = null, lastPlayed = null, libraryHref = null }: Props = $props();

	function formatMonthYear(dateVal: string | null): string {
		if (!dateVal) return '—';
		const date = new Date(dateVal);
		if (Number.isNaN(date.getTime())) return '—';
		return date.toLocaleDateString('en-US', {
			month: 'short',
			year: 'numeric',
			timeZone: 'UTC'
		});
	}
</script>

<section class="fs-panel space-y-4 p-5">
	<h3 class="fs-h2">Your listening summary</h3>

	{#if totalPlays === 0}
		<p class="fs-body text-[var(--fs-muted)]">You haven't scrobbled this yet.</p>
	{:else}
		<dl class="space-y-2.5">
			<div class="flex items-center justify-between gap-3">
				<dt class="fs-meta text-[var(--fs-muted)]">First played</dt>
				<dd class="fs-body fs-tabular text-[var(--fs-ink)]">
					{#if firstPlayed}
						<time datetime={firstPlayed} title={formatUtcTimestamp(firstPlayed)}>
							{formatMonthYear(firstPlayed)}
						</time>
					{:else}
						—
					{/if}
				</dd>
			</div>
			<div class="flex items-center justify-between gap-3">
				<dt class="fs-meta text-[var(--fs-muted)]">Last played</dt>
				<dd class="fs-body fs-tabular text-[var(--fs-ink)]">
					{#if lastPlayed}
						<time datetime={lastPlayed} title={formatUtcTimestamp(lastPlayed)}>
							{formatRelativeTime(lastPlayed)}
						</time>
					{:else}
						—
					{/if}
				</dd>
			</div>
		</dl>

		{#if libraryHref}
			<div class="border-t border-[var(--fs-line)] pt-3.5">
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a href={libraryHref} class="fs-meta fs-link inline-flex items-center gap-1">
					<span>
						View all {totalPlays.toLocaleString()}
						{totalPlays === 1 ? 'play' : 'plays'} in your library
					</span>
					<span aria-hidden="true">→</span>
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>
		{/if}
	{/if}
</section>
