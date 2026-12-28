<script lang="ts">
	import { tick } from 'svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import { announcePolite } from '#lib/announcer.svelte';
	import { getStatsPeriodTitleLabel, type StatsPeriod } from '#lib/stats-period';
	import type { ProfileChartCategory, ProfileChartPageResult } from '#lib/listening-activity';

	interface Props {
		open: boolean;
		category: ProfileChartCategory | null;
		period: StatsPeriod;
		username: string;
		triggerEl?: HTMLElement | null;
		buildArtistHref: (artistName: string) => string;
		buildAlbumHref: (releaseId: string) => string;
		buildTrackHref: (trackKey: string) => string;
		onclose: () => void;
	}

	let {
		open,
		category,
		period,
		username,
		triggerEl = null,
		buildArtistHref,
		buildAlbumHref,
		buildTrackHref,
		onclose
	}: Props = $props();

	let dialogEl = $state<HTMLDialogElement | null>(null);
	let closeButtonEl = $state<HTMLButtonElement | null>(null);
	let listContainerEl = $state<HTMLDivElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;

	let currentPage = $state(1);
	let loading = $state(false);
	let errorMessage = $state<string | null>(null);
	let pageData = $state<ProfileChartPageResult | null>(null);

	const CATEGORY_TITLES: Record<ProfileChartCategory, string> = {
		artists: 'Top artists',
		albums: 'Top albums',
		tracks: 'Top tracks'
	};

	const CATEGORY_UNITS: Record<ProfileChartCategory, { singular: string; plural: string }> = {
		artists: { singular: 'artist', plural: 'artists' },
		albums: { singular: 'album', plural: 'albums' },
		tracks: { singular: 'track', plural: 'tracks' }
	};

	let drawerTitle = $derived(
		category ? `${CATEGORY_TITLES[category]} · ${getStatsPeriodTitleLabel(period)}` : 'Top chart'
	);

	let subtitleText = $derived.by(() => {
		if (!category || !pageData) return '';
		const unit =
			pageData.totalCount === 1
				? CATEGORY_UNITS[category].singular
				: CATEGORY_UNITS[category].plural;
		const base = `${pageData.totalCount.toLocaleString()} ${unit}`;
		return pageData.totalCount > pageData.cappedTotalCount
			? `${base} · showing top ${pageData.cappedTotalCount.toLocaleString()}`
			: base;
	});

	let rangeSummary = $derived.by(() => {
		if (!pageData || pageData.items.length === 0) return 'Showing 0 items';
		const start = (pageData.page - 1) * pageData.pageSize + 1;
		const end = start + pageData.items.length - 1;
		return `Showing ${start}–${end} of ${pageData.cappedTotalCount.toLocaleString()}`;
	});

	function restoreFocus() {
		const target = triggerEl ?? previouslyFocused;
		previouslyFocused = null;
		if (target && target.isConnected) {
			target.focus();
		}
	}

	function getFocusableElements(container: HTMLElement): HTMLElement[] {
		const selector = [
			'a[href]',
			'button:not(:disabled)',
			'input:not(:disabled):not([type="hidden"])',
			'select:not(:disabled)',
			'textarea:not(:disabled)',
			'[tabindex]:not([tabindex="-1"])'
		].join(',');
		return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
			(el) => el.offsetParent !== null || el === document.activeElement
		);
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key !== 'Tab' || !dialogEl) return;
		const focusables = getFocusableElements(dialogEl);
		if (focusables.length === 0) return;

		const first = focusables[0];
		const last = focusables[focusables.length - 1];
		const active = document.activeElement as HTMLElement | null;

		if (e.shiftKey) {
			if (!active || active === first || !dialogEl.contains(active)) {
				e.preventDefault();
				last.focus();
			}
		} else if (!active || active === last || !dialogEl.contains(active)) {
			e.preventDefault();
			first.focus();
		}
	}

	function handleBackdropClick(e: MouseEvent) {
		if (e.target === dialogEl) {
			onclose();
		}
	}

	function handleDialogClose() {
		if (open) {
			onclose();
		}
		restoreFocus();
	}

	let lastResetKey = '';
	$effect(() => {
		const key = `${open}:${category ?? ''}:${period}:${username}`;
		if (key !== lastResetKey) {
			lastResetKey = key;
			currentPage = 1;
			if (!open) {
				pageData = null;
				errorMessage = null;
			}
		}
	});

	$effect(() => {
		const el = dialogEl;
		if (!el) return;

		if (open && category) {
			if (!previouslyFocused && document.activeElement instanceof HTMLElement) {
				previouslyFocused = document.activeElement;
			}
			if (!el.open) {
				void tick().then(() => {
					if (!open || !dialogEl || dialogEl.open) return;
					dialogEl.showModal();
					closeButtonEl?.focus();
				});
			}
		} else if (el.open) {
			el.close();
		} else if (previouslyFocused) {
			restoreFocus();
		}
	});

	let retryToken = $state(0);

	$effect(() => {
		if (!open || !category) return;
		const activeCategory = category;
		const activePeriod = period;
		const activePage = currentPage;
		const activeUsername = username;
		void retryToken;

		const controller = new AbortController();
		loading = true;
		errorMessage = null;

		const url = `/users/${encodeURIComponent(activeUsername)}/charts?category=${encodeURIComponent(activeCategory)}&period=${encodeURIComponent(activePeriod)}&page=${activePage}&include_deltas=1`;

		fetch(url, {
			headers: { accept: 'application/json' },
			signal: controller.signal
		})
			.then(async (res) => {
				if (!res.ok) {
					const payload = (await res.json().catch(() => null)) as { error?: string } | null;
					throw new Error(payload?.error || 'Could not load chart data.');
				}
				return (await res.json()) as ProfileChartPageResult;
			})
			.then((data) => {
				if (controller.signal.aborted) return;
				pageData = data;
				loading = false;
				if (listContainerEl) {
					listContainerEl.scrollTop = 0;
				}
			})
			.catch((err) => {
				if (controller.signal.aborted) return;
				errorMessage = err instanceof Error ? err.message : 'Could not load chart data.';
				loading = false;
			});

		return () => {
			controller.abort();
		};
	});

	function goToPage(nextPage: number) {
		if (!pageData || loading) return;
		const clamped = Math.max(1, Math.min(pageData.totalPages, nextPage));
		if (clamped === currentPage) return;
		currentPage = clamped;
		announcePolite(`Loaded page ${clamped} of ${pageData.totalPages}.`);
	}

	function barPct(playCount: number, maxPlayCount: number): number {
		if (maxPlayCount <= 0) return 0;
		return Math.max(4, Math.round((playCount / maxPlayCount) * 100));
	}

	type DeltaFields = { prev_rank?: number | null; rank_delta?: number | null; is_new?: boolean };

	function deltaInfo(item: unknown): { label: string; title: string } | null {
		const d = item as DeltaFields;
		if (d.is_new) return { label: 'NEW', title: 'New entry in this period' };
		if (typeof d.rank_delta === 'number' && d.rank_delta !== 0) {
			const up = d.rank_delta > 0;
			const prev = d.prev_rank ?? null;
			return {
				label: `${up ? '\u2191' : '\u2193'}${Math.abs(d.rank_delta)}`,
				title: up
					? `Up ${d.rank_delta} place${d.rank_delta === 1 ? '' : 's'}${prev ? ` from #${prev}` : ''}`
					: `Down ${Math.abs(d.rank_delta)} place${Math.abs(d.rank_delta) === 1 ? '' : 's'}${prev ? ` from #${prev}` : ''}`
			};
		}
		return null;
	}
</script>

<dialog
	bind:this={dialogEl}
	aria-labelledby="top-chart-drawer-title"
	aria-describedby="top-chart-drawer-subtitle"
	onclose={handleDialogClose}
	onkeydown={handleKeydown}
	onclick={handleBackdropClick}
	class="fs-drawer fixed inset-y-0 right-0 my-0 mr-0 ml-auto h-dvh max-h-none w-full max-w-[420px] border-0 border-l border-[var(--fs-line)] bg-[var(--fs-surface)] p-0 text-[var(--fs-ink)] shadow-2xl backdrop:bg-[#05080d]/70 backdrop:backdrop-blur-[2px]"
>
	<div class="flex h-full flex-col">
		<div class="flex items-start justify-between gap-4 border-b border-[var(--fs-line)] px-6 py-5">
			<div class="min-w-0">
				<h2 id="top-chart-drawer-title" class="fs-h2 truncate">{drawerTitle}</h2>
				<p id="top-chart-drawer-subtitle" class="fs-meta fs-tabular mt-0.5 text-[var(--fs-muted)]">
					{#if subtitleText}
						{subtitleText}
					{:else if loading}
						Loading…
					{:else}
						&nbsp;
					{/if}
				</p>
			</div>
			<button
				bind:this={closeButtonEl}
				type="button"
				onclick={onclose}
				aria-label="Close drawer"
				class="fs-btn-ghost -mt-1 -mr-1 shrink-0 !px-2.5 !py-1.5"
			>
				✕
			</button>
		</div>

		<div bind:this={listContainerEl} aria-busy={loading} class="flex-1 overflow-y-auto px-6 py-4">
			{#if errorMessage}
				<div
					role="alert"
					class="rounded-xl border border-[var(--fs-danger)]/50 bg-[var(--fs-surface-raised)] p-4"
				>
					<p class="fs-meta text-[var(--fs-danger)]">{errorMessage}</p>
					<button
						type="button"
						onclick={() => {
							retryToken += 1;
						}}
						class="fs-btn-ghost mt-3"
					>
						Try again
					</button>
				</div>
			{:else if loading && !pageData}
				<p class="fs-body py-8 text-center text-[var(--fs-muted)]">Loading chart…</p>
			{:else if pageData && pageData.items.length === 0}
				<p class="fs-body py-8 text-center text-[var(--fs-muted)]">
					No entries recorded in this period yet.
				</p>
			{:else if pageData}
				<ol class="space-y-2.5" class:opacity-60={loading}>
					{#if pageData.category === 'artists'}
						{#each pageData.items as item (item.artistName)}
							{@const pct = barPct(item.playCount, pageData.maxPlayCount)}
							{@const delta = deltaInfo(item)}
							<li>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={buildArtistHref(item.artistName)}
									onclick={onclose}
									aria-label={`Rank ${item.rank}: ${item.artistName}, ${item.playCount} ${item.playCount === 1 ? 'spin' : 'spins'}. Filter recent spins by ${item.artistName}`}
									class="group -mx-2 block rounded-lg p-2 transition-colors hover:bg-[var(--fs-surface-raised)]"
								>
									<div class="mb-1.5 flex items-center justify-between gap-3">
										<div class="flex min-w-0 items-center gap-3">
											<span class="fs-meta fs-tabular w-7 shrink-0 text-[var(--fs-muted)]">
												{item.rank}
											</span>
											{#if delta}
												<span
													class="fs-meta shrink-0 rounded px-1 text-[0.68rem] text-[var(--fs-muted)]"
													title={delta.title}
												>
													{delta.label}<span class="sr-only"> ({delta.title})</span>
												</span>
											{/if}
											<span
												class="fs-body truncate font-medium text-[var(--fs-ink)] transition-colors group-hover:text-[var(--fs-accent)]"
											>
												{item.artistName}
											</span>
										</div>
										<span
											class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-muted)] group-hover:text-[var(--fs-accent)]"
										>
											{item.playCount.toLocaleString()}
										</span>
									</div>
									<div class="ml-10 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
										<div
											class="fs-progress-bar-fill h-full rounded-full bg-[var(--fs-accent)]"
											style={`width: ${pct}%`}
										></div>
									</div>
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</li>
						{/each}
					{:else if pageData.category === 'albums'}
						{#each pageData.items as item (item.releaseId)}
							{@const pct = barPct(item.playCount, pageData.maxPlayCount)}
							{@const delta = deltaInfo(item)}
							<li>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={buildAlbumHref(item.releaseId)}
									onclick={onclose}
									aria-label={`Rank ${item.rank}: ${item.albumName} by ${item.artistName}, ${item.playCount} ${item.playCount === 1 ? 'spin' : 'spins'}. Filter recent spins by this album`}
									class="group -mx-2 block rounded-lg p-2 transition-colors hover:bg-[var(--fs-surface-raised)]"
								>
									<div class="mb-1.5 flex items-center justify-between gap-3">
										<div class="flex min-w-0 items-center gap-3">
											<span class="fs-meta fs-tabular w-7 shrink-0 text-[var(--fs-muted)]">
												{item.rank}
											</span>
											{#if delta}
												<span
													class="fs-meta shrink-0 rounded px-1 text-[0.68rem] text-[var(--fs-muted)]"
													title={delta.title}
												>
													{delta.label}<span class="sr-only"> ({delta.title})</span>
												</span>
											{/if}
											<AlbumArt
												src={item.coverUrl}
												alt=""
												seed={`${item.artistName}:${item.albumName}`}
												sizeClass="h-9 w-9 shrink-0"
												roundedClass="rounded-lg"
											/>
											<div class="min-w-0">
												<p
													class="fs-body truncate font-medium text-[var(--fs-ink)] transition-colors group-hover:text-[var(--fs-accent)]"
												>
													{item.albumName}
												</p>
												<p class="fs-meta truncate text-[var(--fs-muted)]">{item.artistName}</p>
											</div>
										</div>
										<span
											class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-muted)] group-hover:text-[var(--fs-accent)]"
										>
											{item.playCount.toLocaleString()}
										</span>
									</div>
									<div class="ml-10 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
										<div
											class="fs-progress-bar-fill h-full rounded-full bg-[var(--fs-accent)]"
											style={`width: ${pct}%`}
										></div>
									</div>
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</li>
						{/each}
					{:else}
						{#each pageData.items as item (item.normalizedTrackKey)}
							{@const pct = barPct(item.playCount, pageData.maxPlayCount)}
							{@const delta = deltaInfo(item)}
							<li>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={buildTrackHref(item.normalizedTrackKey)}
									onclick={onclose}
									aria-label={`Rank ${item.rank}: ${item.trackName} by ${item.artistName}, ${item.playCount} ${item.playCount === 1 ? 'spin' : 'spins'}. Filter recent spins by this track`}
									class="group -mx-2 block rounded-lg p-2 transition-colors hover:bg-[var(--fs-surface-raised)]"
								>
									<div class="mb-1.5 flex items-center justify-between gap-3">
										<div class="flex min-w-0 items-center gap-3">
											<span class="fs-meta fs-tabular w-7 shrink-0 text-[var(--fs-muted)]">
												{item.rank}
											</span>
											{#if delta}
												<span
													class="fs-meta shrink-0 rounded px-1 text-[0.68rem] text-[var(--fs-muted)]"
													title={delta.title}
												>
													{delta.label}<span class="sr-only"> ({delta.title})</span>
												</span>
											{/if}
											<div class="min-w-0">
												<p
													class="fs-body truncate font-medium text-[var(--fs-ink)] transition-colors group-hover:text-[var(--fs-accent)]"
												>
													{item.trackName}
												</p>
												<p class="fs-meta truncate text-[var(--fs-muted)]">{item.artistName}</p>
											</div>
										</div>
										<span
											class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-muted)] group-hover:text-[var(--fs-accent)]"
										>
											{item.playCount.toLocaleString()}
										</span>
									</div>
									<div class="ml-10 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
										<div
											class="fs-progress-bar-fill h-full rounded-full bg-[var(--fs-warm)]/80"
											style={`width: ${pct}%`}
										></div>
									</div>
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</li>
						{/each}
					{/if}
				</ol>
			{/if}
		</div>

		<div
			class="flex items-center justify-between gap-3 border-t border-[var(--fs-line)] bg-[var(--fs-surface)] px-6 py-4"
		>
			<span class="fs-meta fs-tabular text-[var(--fs-muted)]">{rangeSummary}</span>
			<div class="flex items-center gap-2">
				<button
					type="button"
					disabled={loading || !pageData || pageData.page <= 1}
					onclick={() => goToPage(currentPage - 1)}
					class="fs-btn-ghost !px-3 !py-1.5"
				>
					Previous
				</button>
				<button
					type="button"
					disabled={loading || !pageData || pageData.page >= pageData.totalPages}
					onclick={() => goToPage(currentPage + 1)}
					class="fs-btn-ghost !px-3 !py-1.5"
				>
					Next
				</button>
			</div>
		</div>
	</div>
</dialog>
