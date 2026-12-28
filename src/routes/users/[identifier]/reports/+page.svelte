<script lang="ts">
	import ScrobbleClock from '#lib/components/ScrobbleClock.svelte';
	import { artistHref } from '#lib/entity-urls';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const profileHref = $derived(
		data.profile.username
			? `/users/${encodeURIComponent(data.profile.username)}`
			: `/@${encodeURIComponent(data.profile.handle)}`
	);

	const periods = [
		{ id: 'week', label: 'Week' },
		{ id: 'month', label: 'Month' },
		{ id: 'year', label: 'Year' }
	] as const;

	const dowNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

	const peakLocalLabel = $derived(
		data.report.peak_hour_local === null
			? 'No plays'
			: `${String(data.report.peak_hour_local).padStart(2, '0')}:00 local`
	);
	const peakDayLabel = $derived(
		data.report.peak_day_of_week_local === null ? '—' : dowNames[data.report.peak_day_of_week_local]
	);

	const delta = $derived(data.report.total_scrobbles - data.report.prev_total_scrobbles);
	const deltaLabel = $derived(
		delta === 0
			? 'No change vs previous period'
			: delta > 0
				? `+${delta.toLocaleString()} vs previous period`
				: `${delta.toLocaleString()} vs previous period`
	);
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->

<svelte:head>
	<title>{data.profile.displayName} · Listening report · FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-8">
		<p class="fs-meta text-[var(--fs-muted)]">
			<a href={profileHref} class="fs-link-muted">{data.profile.displayName}</a> · Reports
		</p>
		<h1 class="fs-display mt-1">Listening report</h1>
		<p class="fs-body mt-2 text-[var(--fs-muted)]">
			{data.report.period === 'week' ? 'Week' : data.report.period === 'month' ? 'Month' : 'Year'}
			{data.report.ref} · {data.report.from_iso.slice(0, 10)} to {data.report.to_iso.slice(0, 10)}
		</p>

		<nav aria-label="Report period" class="fs-tablist mt-5">
			{#each periods as p (p.id)}
				<a
					href={`${profileHref}/reports?period=${p.id}`}
					aria-current={data.report.period === p.id ? 'page' : undefined}
					class="fs-tab"
				>
					{p.label}
				</a>
			{/each}
		</nav>

		{#if data.years.length > 0}
			<nav aria-label="Year in review" class="mt-3 flex flex-wrap gap-2">
				{#each data.years as year (year)}
					<a href={`${profileHref}/reports/${year}`} class="fs-btn-secondary min-h-9 text-sm">
						{year} in review
					</a>
				{/each}
			</nav>
		{/if}
	</section>

	<section class="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
		<div class="fs-panel p-5">
			<p class="fs-meta text-[var(--fs-muted)]">Scrobbles</p>
			<p class="fs-display fs-tabular mt-1">{data.report.total_scrobbles.toLocaleString()}</p>
			<p class="fs-meta mt-1 text-[var(--fs-muted)]">{deltaLabel}</p>
		</div>
		<div class="fs-panel p-5">
			<p class="fs-meta text-[var(--fs-muted)]">Active days</p>
			<p class="fs-display fs-tabular mt-1">{data.report.active_days.toLocaleString()}</p>
			<p class="fs-meta mt-1 text-[var(--fs-muted)]">
				Longest streak: {data.report.longest_streak_days}
				{data.report.longest_streak_days === 1 ? 'day' : 'days'}
			</p>
		</div>
		<div class="fs-panel p-5">
			<p class="fs-meta text-[var(--fs-muted)]">Peak hour</p>
			<p class="fs-display fs-tabular mt-1">{peakLocalLabel}</p>
			<p class="fs-meta mt-1 text-[var(--fs-muted)]">
				{data.report.peak_hour_utc === null
					? '—'
					: `${String(data.report.peak_hour_utc).padStart(2, '0')}:00 UTC`}
			</p>
		</div>
		<div class="fs-panel p-5">
			<p class="fs-meta text-[var(--fs-muted)]">Peak day</p>
			<p class="fs-display mt-1">{peakDayLabel}</p>
			<p class="fs-meta mt-1 text-[var(--fs-muted)]">
				{data.report.discovery.artist_discovery_pct}% new artists
			</p>
		</div>
	</section>

	<section class="mt-8">
		<h2 class="fs-h2 mb-4">Scrobble clock</h2>
		<ScrobbleClock
			hourOfDay={data.report.hour_of_day}
			dayOfWeek={data.report.day_of_week}
			tzOffsetMinutes={data.report.tz_offset_minutes}
		/>
	</section>

	<section class="mt-8 grid gap-8 lg:grid-cols-3">
		<div>
			<h2 class="fs-h2 mb-4">Top artists</h2>
			<ol class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each data.report.top_artists as item (item.artist)}
					<li class="flex items-center justify-between gap-3 px-4 py-2.5">
						<a href={item.url} class="fs-body fs-link truncate">{item.artist}</a>
						<span class="fs-meta fs-tabular text-[var(--fs-muted)]">{item.plays}</span>
					</li>
				{/each}
			</ol>
		</div>
		<div>
			<h2 class="fs-h2 mb-4">Top albums</h2>
			<ol class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each data.report.top_albums as item (item.release_id)}
					<li class="flex items-center justify-between gap-3 px-4 py-2.5">
						<div class="min-w-0">
							<a href={item.url} class="fs-body fs-link block truncate">{item.album}</a>
							<a href={artistHref(item.artist)} class="fs-meta fs-link-muted truncate">
								{item.artist}
							</a>
						</div>
						<span class="fs-meta fs-tabular text-[var(--fs-muted)]">{item.plays}</span>
					</li>
				{/each}
			</ol>
		</div>
		<div>
			<h2 class="fs-h2 mb-4">Top tracks</h2>
			<ol class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each data.report.top_tracks as item (`${item.artist}:${item.track}`)}
					<li class="flex items-center justify-between gap-3 px-4 py-2.5">
						<div class="min-w-0">
							<a href={item.url} class="fs-body fs-link block truncate">{item.track}</a>
							<a href={artistHref(item.artist)} class="fs-meta fs-link-muted truncate">
								{item.artist}
							</a>
						</div>
						<span class="fs-meta fs-tabular text-[var(--fs-muted)]">{item.plays}</span>
					</li>
				{/each}
			</ol>
		</div>
	</section>

	{#if data.report.top_tags.length > 0}
		<section class="mt-8">
			<h2 class="fs-h2 mb-4">Top tags</h2>
			<ul class="flex flex-wrap gap-2">
				{#each data.report.top_tags as t (t.tag)}
					<li>
						<a href={`/tag/${encodeURIComponent(t.tag.toLowerCase())}`} class="fs-pill">
							{t.tag} <span class="fs-tabular text-[var(--fs-muted)]">{t.count}</span>
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</main>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
