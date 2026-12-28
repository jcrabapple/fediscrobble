<script lang="ts">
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

	const offsetLabel = $derived(
		tzOffsetMinutes === 0
			? 'UTC'
			: `UTC${tzOffsetMinutes > 0 ? '+' : '-'}${String(Math.floor(Math.abs(tzOffsetMinutes) / 60)).padStart(2, '0')}:${String(Math.abs(tzOffsetMinutes) % 60).padStart(2, '0')}`
	);
</script>

<div class="fs-panel p-6">
	<p class="fs-meta mb-4 text-[var(--fs-muted)]">
		{total.toLocaleString()} plays · times shown in {offsetLabel}
	</p>

	<div class="grid gap-6 lg:grid-cols-2">
		<div>
			<h3 class="fs-meta mb-2 font-semibold">Hour of day</h3>
			<ol class="grid grid-cols-12 gap-1" aria-label="Plays by hour of day">
				{#each hourOfDay as count, hour (hour)}
					<li class="flex flex-col items-center gap-1">
						<span
							class="block w-full rounded-t bg-[var(--fs-accent)]"
							style={`height: ${Math.max(4, Math.round((count / maxHour) * 72))}px; opacity: ${count === 0 ? 0.18 : 0.85}`}
							aria-hidden="true"
						></span>
						<span class="fs-meta fs-tabular text-[0.62rem] text-[var(--fs-muted)]">
							{String(hour).padStart(2, '0')}
						</span>
						<span class="sr-only">{count} plays at {hour}:00</span>
					</li>
				{/each}
			</ol>
		</div>

		<div>
			<h3 class="fs-meta mb-2 font-semibold">Day of week</h3>
			<ol class="space-y-2" aria-label="Plays by day of week">
				{#each dayOfWeek as count, dow (dow)}
					<li class="flex items-center gap-3">
						<span class="fs-meta w-9 shrink-0 text-[var(--fs-muted)]">{dowNames[dow]}</span>
						<span class="block h-3 flex-1 rounded bg-[var(--fs-surface-raised)]" aria-hidden="true">
							<span
								class="block h-3 rounded bg-[var(--fs-accent)]"
								style={`width: ${Math.round((count / maxDay) * 100)}%`}
							></span>
						</span>
						<span class="fs-meta fs-tabular w-10 shrink-0 text-right text-[var(--fs-muted)]">
							{count}
						</span>
					</li>
				{/each}
			</ol>
		</div>
	</div>
</div>
