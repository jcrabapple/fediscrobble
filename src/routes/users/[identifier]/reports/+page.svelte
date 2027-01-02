<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import ProfileSubpageHeader from '#lib/components/ProfileSubpageHeader.svelte';
	import ScrobbleClock from '#lib/components/ScrobbleClock.svelte';
	import { artistHref } from '#lib/entity-urls';
	import { getProfileBasePath } from '#lib/profile-navigation';
	import { buildReportHref, formatTzOffsetLabel, type ReportPeriod } from '#lib/report-controls';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let browserTzOffset = $state<number | null>(null);

	onMount(() => {
		const detected = -new Date().getTimezoneOffset();
		browserTzOffset = detected;

		if (!page.url.searchParams.has('tz_offset') && detected !== 0) {
			const nextUrl = new URL(page.url.href);
			nextUrl.searchParams.set('tz_offset', String(detected));
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			void goto(`${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`, {
				replaceState: true,
				reset: false
			});
		}
	});

	const profileHref = $derived(getProfileBasePath(page.url.pathname, data.profile));

	const periods = [
		{ id: 'week', label: 'Week' },
		{ id: 'month', label: 'Month' },
		{ id: 'year', label: 'Year' }
	] as const;

	const dowNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

	const periodNoun = $derived(
		data.report.period === 'week' ? 'week' : data.report.period === 'month' ? 'month' : 'year'
	);

	const tzLabel = $derived(formatTzOffsetLabel(data.report.tz_offset_minutes));

	const peakLocalLabel = $derived(
		data.report.peak_hour_local === null
			? 'No plays'
			: `${String(data.report.peak_hour_local).padStart(2, '0')}:00 ${tzLabel}`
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

	function periodTabHref(period: ReportPeriod): string {
		return buildReportHref({
			profileHref,
			period,
			tzOffsetMinutes: data.report.tz_offset_minutes,
			includeExplicitZeroTz: data.hasExplicitTzOffset
		});
	}

	function stepHref(ref: string | null): string {
		return buildReportHref({
			profileHref,
			period: data.report.period,
			ref,
			tzOffsetMinutes: data.report.tz_offset_minutes,
			includeExplicitZeroTz: data.hasExplicitTzOffset,
			yearInReview: data.isYearInReviewRoute
		});
	}

	const prevHref = $derived(stepHref(data.navigation.prevRef));
	const nextHref = $derived(data.navigation.nextRef ? stepHref(data.navigation.nextRef) : null);
	const currentHref = $derived(
		data.isYearInReviewRoute
			? stepHref(data.navigation.currentRef)
			: periodTabHref(data.report.period)
	);

	const latestActiveHref = $derived.by(() => {
		const target = data.latestActive;
		if (!target) return null;
		if (target.period === data.report.period && target.ref === data.report.ref) return null;
		return buildReportHref({
			profileHref,
			period: target.period,
			ref: target.ref,
			tzOffsetMinutes: data.report.tz_offset_minutes,
			includeExplicitZeroTz: data.hasExplicitTzOffset,
			yearInReview: data.isYearInReviewRoute && target.period === 'year'
		});
	});

	const toggleTargetTz = $derived(
		data.report.tz_offset_minutes !== 0
			? 0
			: browserTzOffset !== null && browserTzOffset !== 0
				? browserTzOffset
				: null
	);

	const tzToggleHref = $derived.by(() => {
		if (toggleTargetTz === null) return null;
		return buildReportHref({
			profileHref,
			period: data.report.period,
			ref: data.isYearInReviewRoute
				? data.report.ref
				: data.navigation.isCurrentPeriod
					? null
					: data.report.ref,
			tzOffsetMinutes: toggleTargetTz,
			includeExplicitZeroTz: toggleTargetTz === 0,
			yearInReview: data.isYearInReviewRoute
		});
	});
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->

<svelte:head>
	<title>{data.profile.displayName} · Listening report · FediScrobble</title>
	{#if data.profile.username}
		<link
			rel="canonical"
			href={`${data.publicOrigin}/users/${encodeURIComponent(data.profile.username)}/reports`}
		/>
	{/if}
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<ProfileSubpageHeader
		profile={data.profile}
		basePath={profileHref}
		activeSection="reports"
		heading="Listening report"
	>
		{#snippet subtitle()}
			<p class="fs-body fs-tabular mt-1 text-[var(--fs-muted)]">
				{data.report.period === 'week' ? 'Week' : data.report.period === 'month' ? 'Month' : 'Year'}
				{data.report.ref} · {data.report.from_iso.slice(0, 10)} to {data.report.to_iso.slice(0, 10)}
			</p>
		{/snippet}
	</ProfileSubpageHeader>

	<section class="fs-panel p-5 sm:p-6">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div class="flex flex-wrap items-center gap-3">
				<nav aria-label="Report period" class="fs-tablist border-b-0">
					{#each periods as p (p.id)}
						<a
							href={periodTabHref(p.id)}
							aria-current={data.report.period === p.id ? 'page' : undefined}
							class="fs-tab"
						>
							{p.label}
						</a>
					{/each}
				</nav>

				<nav aria-label="Period history" class="inline-flex items-center gap-1.5">
					<a
						href={prevHref}
						class="fs-btn-ghost min-h-9 px-3 py-1.5"
						aria-label={`Previous ${periodNoun} (${data.navigation.prevRef})`}
					>
						Previous
					</a>
					{#if !data.navigation.isCurrentPeriod}
						<a
							href={currentHref}
							class="fs-btn-ghost min-h-9 px-3 py-1.5"
							aria-label={`Current ${periodNoun} (${data.navigation.currentRef})`}
						>
							Current
						</a>
					{/if}
					{#if nextHref}
						<a
							href={nextHref}
							class="fs-btn-ghost min-h-9 px-3 py-1.5"
							aria-label={`Next ${periodNoun} (${data.navigation.nextRef})`}
						>
							Next
						</a>
					{:else}
						<button
							type="button"
							disabled
							class="fs-btn-ghost min-h-9 px-3 py-1.5"
							aria-label={data.navigation.isCurrentPeriod
								? `Next ${periodNoun} unavailable on current period`
								: `Next ${periodNoun} unavailable for future period`}
						>
							Next
						</button>
					{/if}
				</nav>
			</div>

			{#if tzToggleHref !== null && toggleTargetTz !== null}
				<a
					href={tzToggleHref}
					class="fs-btn-ghost fs-tabular min-h-9 rounded-full px-3.5 py-1.5 text-xs"
				>
					<span
						class="h-2 w-2 rounded-full {data.report.tz_offset_minutes !== 0
							? 'bg-[var(--fs-accent)]'
							: 'bg-[var(--fs-muted)]'}"
						aria-hidden="true"
					></span>
					<span>
						Times in {tzLabel} · Switch to {formatTzOffsetLabel(toggleTargetTz)}
					</span>
				</a>
			{:else}
				<span
					class="fs-meta fs-tabular inline-flex min-h-9 items-center gap-2 rounded-full border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] px-3.5 py-1.5 text-xs text-[var(--fs-muted)]"
				>
					<span class="h-2 w-2 rounded-full bg-[var(--fs-muted)]" aria-hidden="true"></span>
					<span>Times in {tzLabel}</span>
				</span>
			{/if}
		</div>

		{#if data.years.length > 0}
			<nav aria-label="Year in review" class="mt-3 flex flex-wrap gap-2">
				{#each data.years as year (year)}
					<a
						href={buildReportHref({
							profileHref,
							ref: String(year),
							yearInReview: true,
							tzOffsetMinutes: data.report.tz_offset_minutes,
							includeExplicitZeroTz: data.hasExplicitTzOffset
						})}
						aria-current={data.isYearInReviewRoute && data.report.ref === String(year)
							? 'page'
							: undefined}
						class="fs-btn-ghost min-h-8 rounded-full px-3 py-1 text-xs"
					>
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
			<p
				class="fs-tabular mt-2 text-2xl leading-tight font-bold tracking-tight whitespace-nowrap text-[var(--fs-ink)]"
			>
				{peakLocalLabel}
			</p>
			<p class="fs-meta fs-tabular mt-1 text-[var(--fs-muted)]">
				{data.report.peak_hour_utc === null
					? '—'
					: `${String(data.report.peak_hour_utc).padStart(2, '0')}:00 UTC`}
			</p>
		</div>
		<div class="fs-panel p-5">
			<p class="fs-meta text-[var(--fs-muted)]">Peak day</p>
			<p class="mt-2 text-2xl leading-tight font-bold tracking-tight text-[var(--fs-ink)]">
				{peakDayLabel}
			</p>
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

	{#if data.report.total_scrobbles === 0}
		<section
			aria-label="Empty listening period"
			class="fs-panel mt-8 flex flex-col items-center justify-center gap-3 p-8 text-center"
		>
			<h2 class="fs-h2">No plays recorded for this period</h2>
			<p class="fs-body max-w-md text-[var(--fs-muted)]">
				{#if latestActiveHref}
					Step to an earlier window or jump to your latest listening activity.
				{:else}
					No scrobbles were recorded in this window. Step to an earlier period to check past
					listening history.
				{/if}
			</p>
			<div class="mt-2 flex flex-wrap items-center justify-center gap-3">
				<a href={prevHref} class="fs-btn-ghost min-h-10 px-4 py-2">View previous period</a>
				{#if latestActiveHref}
					<a href={latestActiveHref} class="fs-btn-ghost min-h-10 px-4 py-2">
						Jump to latest active period
					</a>
				{/if}
			</div>
		</section>
	{:else}
		<section class="mt-8 grid gap-8 lg:grid-cols-3">
			<div>
				<h2 class="fs-h2 mb-4">Top artists</h2>
				{#if data.report.top_artists.length > 0}
					<ol class="fs-panel divide-y divide-[var(--fs-line)]">
						{#each data.report.top_artists as item (item.artist)}
							<li class="flex items-center justify-between gap-3 px-4 py-2.5">
								<a href={item.url} class="fs-body fs-link truncate">{item.artist}</a>
								<span class="fs-meta fs-tabular text-[var(--fs-muted)]">{item.plays}</span>
							</li>
						{/each}
					</ol>
				{:else}
					<p class="fs-panel fs-meta p-4 text-[var(--fs-muted)]">
						No ranked artists in this period.
					</p>
				{/if}
			</div>
			<div>
				<h2 class="fs-h2 mb-4">Top albums</h2>
				{#if data.report.top_albums.length > 0}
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
				{:else}
					<p class="fs-panel fs-meta p-4 text-[var(--fs-muted)]">
						No ranked albums in this period.
					</p>
				{/if}
			</div>
			<div>
				<h2 class="fs-h2 mb-4">Top tracks</h2>
				{#if data.report.top_tracks.length > 0}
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
				{:else}
					<p class="fs-panel fs-meta p-4 text-[var(--fs-muted)]">
						No ranked tracks in this period.
					</p>
				{/if}
			</div>
		</section>
	{/if}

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
