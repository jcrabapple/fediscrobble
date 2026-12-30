<script lang="ts">
	import { formatTzOffsetLabel } from '#lib/report-controls';

	let {
		hourOfDay,
		dayOfWeek,
		tzOffsetMinutes = 0
	}: {
		hourOfDay: number[];
		dayOfWeek: number[];
		tzOffsetMinutes?: number;
	} = $props();

	const dowNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

	const maxHour = $derived(Math.max(1, ...hourOfDay));
	const maxDay = $derived(Math.max(1, ...dayOfWeek));
	const total = $derived(hourOfDay.reduce((a, b) => a + b, 0));

	const offsetLabel = $derived(formatTzOffsetLabel(tzOffsetMinutes));
</script>

<div class="fs-panel p-6">
	<p class="fs-meta fs-tabular mb-4 text-[var(--fs-muted)]">
		{total.toLocaleString()}
		{total === 1 ? 'play' : 'plays'} · times shown in {offsetLabel}
	</p>

	<div class="grid gap-6 lg:grid-cols-12">
		<div class="lg:col-span-7">
			<h3 class="fs-meta mb-2 font-semibold">Hour of day</h3>
			<div class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-tint)] p-3 sm:p-4">
				<ol
					class="grid grid-cols-12 gap-y-3 md:grid-cols-[repeat(24,minmax(0,1fr))]"
					aria-label="Plays by hour of day"
				>
					{#each hourOfDay as count, hour (hour)}
						{@const hourLabel = String(hour).padStart(2, '0')}
						{@const barHeight = Math.max(4, Math.round((count / maxHour) * 68))}
						{@const isPeak = total > 0 && count === maxHour}
						<li
							class="flex min-w-0 flex-col items-center gap-1.5"
							title={`${hourLabel}:00 · ${count} ${count === 1 ? 'play' : 'plays'}`}
						>
							<div
								class="flex h-[72px] w-full items-end border-b border-[var(--fs-line)] px-[2px] pb-0.5"
							>
								<span
									class="fs-activity-bar block w-full rounded-t transition-opacity {isPeak
										? 'bg-[var(--fs-accent-hover)] opacity-100'
										: count === 0
											? 'bg-[var(--fs-accent)] opacity-18'
											: 'bg-[var(--fs-accent)] opacity-85'}"
									data-active={isPeak ? 'true' : undefined}
									data-empty={count === 0 ? 'true' : undefined}
									style={`height: ${barHeight}px`}
									aria-hidden="true"
								></span>
							</div>
							<span
								class="fs-meta fs-tabular text-[0.62rem] leading-none text-[var(--fs-muted)]"
								aria-hidden="true"
							>
								{hourLabel}
							</span>
							<span class="sr-only">
								{count}
								{count === 1 ? 'play' : 'plays'} at {hourLabel}:00
							</span>
						</li>
					{/each}
				</ol>
			</div>
		</div>

		<div class="lg:col-span-5">
			<h3 class="fs-meta mb-2 font-semibold">Day of week</h3>
			<div class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-tint)] p-3 sm:p-4">
				<ol class="space-y-2.5" aria-label="Plays by day of week">
					{#each dayOfWeek as count, dow (dow)}
						{@const isPeakDay = total > 0 && count === maxDay}
						<li class="flex items-center gap-3">
							<span
								class="fs-meta w-9 shrink-0 {isPeakDay
									? 'font-semibold text-[var(--fs-accent)]'
									: 'text-[var(--fs-muted)]'}"
							>
								{dowNames[dow]}
							</span>
							<span
								class="block h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--fs-surface-raised)]"
								aria-hidden="true"
							>
								<span
									class="fs-progress-bar-fill block h-full rounded-full {isPeakDay
										? 'bg-[var(--fs-accent-hover)]'
										: 'bg-[var(--fs-accent)]'}"
									style={`width: ${Math.round((count / maxDay) * 100)}%`}
								></span>
							</span>
							<span
								class="fs-meta fs-tabular w-10 shrink-0 text-right {isPeakDay
									? 'font-semibold text-[var(--fs-accent)]'
									: 'text-[var(--fs-muted)]'}"
							>
								{count}
							</span>
						</li>
					{/each}
				</ol>
			</div>
		</div>
	</div>
</div>
