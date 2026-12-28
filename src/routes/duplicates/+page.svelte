<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { announcePolite } from '#lib/announcer.svelte';
	import {
		DEFAULT_DUPLICATE_WINDOW_SECONDS,
		DUPLICATE_WINDOW_PRESETS,
		MERGEABLE_FIELD_LABELS,
		chunkMergeCleanClusters,
		formatDurationSpan,
		getMergePlanForCluster,
		type CleanupProgressState,
		type CleanupReviewItem,
		type DuplicateClusterDto,
		type DuplicatePlayDto,
		type DuplicateScanResponse,
		type MergeCleanResponse
	} from '#lib/duplicates';
	import { formatScrobbleSource } from '#lib/format-source';
	import DuplicateCleanupDialog from '#lib/components/DuplicateCleanupDialog.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let windowSeconds = $state<number>(DEFAULT_DUPLICATE_WINDOW_SECONDS);
	let clusters = $state<DuplicateClusterDto[]>([]);
	let includedByClusterId = $state<Record<string, boolean>>({});
	let keeperByClusterId = $state<Record<string, string>>({});
	let mergeMetadata = $state(true);

	let scanning = $state(false);
	let scanStopped = $state(false);
	let hasScannedOnce = $state(false);
	let scanError = $state<string | null>(null);
	let scannedCount = $state(0);
	let totalScrobbles = $state(0);
	let scanAbortController: AbortController | null = null;

	let dialogOpen = $state(false);
	let cleanupStopRequested = false;
	let cleanupAbortController: AbortController | null = null;
	let cleanupProgress = $state<CleanupProgressState>({
		phase: 'review',
		currentBatch: 0,
		totalBatches: 0,
		deletedSoFar: 0,
		totalToDelete: 0,
		mergedPlays: 0,
		mergedFields: 0,
		stopped: false,
		error: null
	});
	let lastCleanupBanner = $state<string | null>(null);

	$effect(() => {
		if (!hasScannedOnce && totalScrobbles === 0) {
			totalScrobbles = data.totalScrobbles;
		}
	});

	let totalExtraPlaysFound = $derived(
		clusters.reduce((sum, cluster) => sum + Math.max(0, cluster.plays.length - 1), 0)
	);

	let reviewItems = $derived.by((): CleanupReviewItem[] => {
		const items: CleanupReviewItem[] = [];
		for (const cluster of clusters) {
			if (!includedByClusterId[cluster.id]) continue;
			const keeperId = keeperByClusterId[cluster.id] ?? cluster.suggestedKeeperId;
			const keeper =
				cluster.plays.find((play) => play.id === keeperId) ??
				cluster.plays.find((play) => play.id === cluster.suggestedKeeperId) ??
				cluster.plays[0];
			if (!keeper) continue;
			const deletes = cluster.plays.filter((play) => play.id !== keeper.id);
			if (deletes.length === 0) continue;
			const plan = getMergePlanForCluster(keeper, deletes);
			items.push({
				cluster,
				keeper,
				deletes,
				mergeFields: plan.fields
			});
		}
		return items;
	});

	let selectedKeepCount = $derived(reviewItems.length);
	let selectedDeleteCount = $derived(
		reviewItems.reduce((sum, item) => sum + item.deletes.length, 0)
	);
	let selectedMergeFieldCount = $derived.by(() => {
		if (!mergeMetadata) return 0;
		return reviewItems.reduce((sum, item) => sum + item.mergeFields.length, 0);
	});

	let scanProgressPct = $derived(
		totalScrobbles > 0 ? Math.min(100, Math.round((scannedCount / totalScrobbles) * 100)) : 0
	);

	let allSelected = $derived(
		clusters.length > 0 && clusters.every((cluster) => Boolean(includedByClusterId[cluster.id]))
	);

	function formatPlayTimestamp(iso: string): string {
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return iso;
		const datePart = date.toLocaleDateString('en-US', {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
		const timePart = date.toLocaleTimeString('en-US', {
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hour12: false
		});
		return `${datePart} · ${timePart}`;
	}

	function formatDuration(ms: number | null): string | null {
		if (typeof ms !== 'number' || ms <= 0) return null;
		const totalSec = Math.round(ms / 1000);
		const m = Math.floor(totalSec / 60);
		const s = totalSec % 60;
		return `${m}:${String(s).padStart(2, '0')}`;
	}

	function metadataBadgesForPlay(
		play: DuplicatePlayDto,
		excludeLabels: readonly string[] = []
	): string[] {
		const badges: string[] = [];
		if (play.recordingMbid || play.trackMbId) badges.push('MBID');
		if (play.isrc) badges.push('ISRC');
		if (play.hasArtistMbids) badges.push('Artist MBIDs');
		if (play.originUrl) badges.push('Origin URL');
		const dur = formatDuration(play.durationMs);
		if (dur) badges.push(dur);
		if (play.hasApActivityUri) badges.push('ActivityPub');
		if (play.hasAtprotoUri || play.hasAtprotoAlphaUri) badges.push('ATProto');
		if (excludeLabels.length === 0) return badges;
		return badges.filter((badge) => !excludeLabels.includes(badge));
	}

	function stopScan() {
		if (scanAbortController) {
			scanAbortController.abort();
			scanAbortController = null;
		}
		scanning = false;
		scanStopped = true;
		announcePolite(`Duplicate scan stopped after scanning ${scannedCount} plays.`);
	}

	async function startScan(nextWindowSeconds = windowSeconds) {
		if (scanAbortController) {
			scanAbortController.abort();
		}
		windowSeconds = nextWindowSeconds;
		scanning = true;
		scanStopped = false;
		scanError = null;
		lastCleanupBanner = null;
		clusters = [];
		includedByClusterId = {};
		keeperByClusterId = {};
		scannedCount = 0;

		const controller = new AbortController();
		scanAbortController = controller;

		let cursor: string | null = null;
		let cumulativeScanned = 0;
		const seenClusterIds: Record<string, true> = {};

		try {
			while (true) {
				let query = `windowSeconds=${encodeURIComponent(String(nextWindowSeconds))}&limit=1000`;
				if (cursor) {
					query += `&cursor=${encodeURIComponent(cursor)}`;
				}

				const res = await fetch(`/api/scrobbles/duplicates?${query}`, {
					signal: controller.signal
				});
				const payload = (await res.json().catch(() => null)) as
					(DuplicateScanResponse & { error?: string }) | null;

				if (!res.ok || !payload) {
					scanError = payload?.error ?? 'Could not scan scrobble history.';
					break;
				}

				totalScrobbles = payload.totalScrobbles;
				cumulativeScanned += payload.scannedCount;
				scannedCount = cumulativeScanned;

				if (payload.clusters.length > 0) {
					const fresh = payload.clusters.filter((c) => !seenClusterIds[c.id]);
					for (const c of fresh) {
						seenClusterIds[c.id] = true;
					}
					if (fresh.length > 0) {
						clusters = [...clusters, ...fresh];
						const nextIncluded = { ...includedByClusterId };
						const nextKeepers = { ...keeperByClusterId };
						for (const c of fresh) {
							nextIncluded[c.id] = true;
							nextKeepers[c.id] = c.suggestedKeeperId;
						}
						includedByClusterId = nextIncluded;
						keeperByClusterId = nextKeepers;
					}
				}

				if (!payload.hasMore || !payload.nextCursor) {
					break;
				}
				cursor = payload.nextCursor;
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') {
				scanStopped = true;
			} else {
				scanError = 'Network error while scanning scrobble history.';
			}
		} finally {
			if (scanAbortController === controller) {
				scanAbortController = null;
			}
			scanning = false;
			hasScannedOnce = true;
			if (!scanError && !scanStopped) {
				announcePolite(
					clusters.length === 0
						? 'Scan complete. No duplicate scrobbles found.'
						: `Scan complete. Found ${clusters.length} duplicate groups with ${totalExtraPlaysFound} extra plays.`
				);
			}
		}
	}

	function selectWindow(seconds: number) {
		if (seconds === windowSeconds && !scanning) return;
		void startScan(seconds);
	}

	function toggleAllClusters() {
		const nextValue = !allSelected;
		const nextIncluded: Record<string, boolean> = {};
		for (const cluster of clusters) {
			nextIncluded[cluster.id] = nextValue;
		}
		includedByClusterId = nextIncluded;
	}

	function openCleanupDialog() {
		if (selectedDeleteCount === 0 || scanning) return;
		cleanupStopRequested = false;
		cleanupProgress = {
			phase: 'review',
			currentBatch: 0,
			totalBatches: 0,
			deletedSoFar: 0,
			totalToDelete: selectedDeleteCount,
			mergedPlays: 0,
			mergedFields: 0,
			stopped: false,
			error: null
		};
		dialogOpen = true;
	}

	function stopCleanup() {
		cleanupStopRequested = true;
		if (cleanupAbortController) {
			cleanupAbortController.abort();
			cleanupAbortController = null;
		}
	}

	function closeCleanupDialog() {
		if (cleanupProgress.phase === 'running') return;
		dialogOpen = false;
	}

	async function executeCleanup() {
		const snapshotItems = [...reviewItems];
		if (snapshotItems.length === 0) return;

		const clusterInputs = snapshotItems.map((item) => ({
			keep_id: item.keeper.id,
			delete_ids: item.deletes.map((play) => play.id)
		}));
		const batches = chunkMergeCleanClusters(clusterInputs, 200);
		const totalToDelete = snapshotItems.reduce((sum, item) => sum + item.deletes.length, 0);

		cleanupStopRequested = false;
		cleanupProgress = {
			phase: 'running',
			currentBatch: 0,
			totalBatches: batches.length,
			deletedSoFar: 0,
			totalToDelete,
			mergedPlays: 0,
			mergedFields: 0,
			stopped: false,
			error: null
		};

		const deletedPlayIds: Record<string, true> = {};
		let deletedSoFar = 0;
		let mergedPlays = 0;
		let mergedFields = 0;
		let errorMsg: string | null = null;

		for (let i = 0; i < batches.length; i++) {
			if (cleanupStopRequested) {
				break;
			}
			const batch = batches[i];
			cleanupProgress = {
				...cleanupProgress,
				currentBatch: i + 1
			};

			const controller = new AbortController();
			cleanupAbortController = controller;

			try {
				const res = await fetch('/api/scrobbles/duplicates/merge-clean', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						merge_metadata: mergeMetadata,
						clusters: batch
					}),
					signal: controller.signal
				});
				const payload = (await res.json().catch(() => null)) as
					(MergeCleanResponse & { error?: string }) | null;

				if (!res.ok || !payload) {
					errorMsg = payload?.error ?? 'Batch cleanup failed.';
					break;
				}

				deletedSoFar += payload.deleted;
				mergedPlays += payload.merged;
				mergedFields += payload.merged_fields;
				for (const entry of batch) {
					for (const delId of entry.delete_ids) {
						deletedPlayIds[delId] = true;
					}
				}

				cleanupProgress = {
					...cleanupProgress,
					deletedSoFar,
					mergedPlays,
					mergedFields
				};
			} catch (err) {
				if (err instanceof DOMException && err.name === 'AbortError') {
					cleanupStopRequested = true;
				} else {
					errorMsg = 'Network error while cleaning duplicate plays.';
				}
				break;
			} finally {
				if (cleanupAbortController === controller) {
					cleanupAbortController = null;
				}
			}
		}

		// Remove deleted plays from local cluster state and drop resolved clusters
		if (Object.keys(deletedPlayIds).length > 0) {
			const remainingClusters: DuplicateClusterDto[] = [];
			const nextIncluded: Record<string, boolean> = {};
			const nextKeepers: Record<string, string> = {};

			for (const cluster of clusters) {
				const remainingPlays = cluster.plays.filter((play) => !deletedPlayIds[play.id]);
				if (remainingPlays.length >= 2) {
					remainingClusters.push({
						...cluster,
						plays: remainingPlays
					});
					nextIncluded[cluster.id] = Boolean(includedByClusterId[cluster.id]);
					const existingKeeper = keeperByClusterId[cluster.id];
					nextKeepers[cluster.id] = remainingPlays.some((p) => p.id === existingKeeper)
						? existingKeeper
						: remainingPlays[0].id;
				}
			}

			clusters = remainingClusters;
			includedByClusterId = nextIncluded;
			keeperByClusterId = nextKeepers;
			totalScrobbles = Math.max(0, totalScrobbles - deletedSoFar);
		}

		cleanupProgress = {
			...cleanupProgress,
			phase: 'done',
			deletedSoFar,
			mergedPlays,
			mergedFields,
			stopped: cleanupStopRequested,
			error: errorMsg
		};

		if (deletedSoFar > 0) {
			const mergeSuffix =
				mergedPlays > 0
					? ` and merged ${mergedFields} ${mergedFields === 1 ? 'field' : 'fields'} into ${mergedPlays} ${mergedPlays === 1 ? 'kept play' : 'kept plays'}`
					: '';
			lastCleanupBanner = `Removed ${deletedSoFar} duplicate ${deletedSoFar === 1 ? 'play' : 'plays'}${mergeSuffix}.`;
			announcePolite(lastCleanupBanner);
		}
	}

	onMount(() => {
		void startScan(windowSeconds);
		return () => {
			scanAbortController?.abort();
			cleanupAbortController?.abort();
		};
	});
</script>

<svelte:head>
	<title>Duplicate cleanup — FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
	<!-- Page Header -->
	<div class="mb-6 flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
		<div class="max-w-2xl">
			<h1 class="fs-display">Duplicate cleanup</h1>
			<p class="fs-body mt-2 text-[var(--fs-muted)]">
				Scan your listening history for overlapping scrobbles, keep the richest copy, and merge
				missing metadata before deleting extras.
			</p>
		</div>
		<div class="shrink-0">
			{#if data.from === 'profile'}
				<a
					href={resolve('/users/[identifier]', { identifier: data.username })}
					class="fs-btn-ghost"
				>
					<svg
						aria-hidden="true"
						viewBox="0 0 20 20"
						fill="none"
						stroke="currentColor"
						stroke-width="1.75"
						class="h-4 w-4"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d="M12.5 15l-5-5 5-5" />
					</svg>
					<span>Back to profile</span>
				</a>
			{:else}
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a href={`${resolve('/settings')}?tab=rules`} class="fs-btn-ghost">
					<svg
						aria-hidden="true"
						viewBox="0 0 20 20"
						fill="none"
						stroke="currentColor"
						stroke-width="1.75"
						class="h-4 w-4"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d="M12.5 15l-5-5 5-5" />
					</svg>
					<span>Back to settings</span>
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{/if}
		</div>
	</div>

	<!-- Compact Horizontal Control Panel -->
	<section aria-label="Scan controls" class="fs-panel mb-6 px-4 py-3.5">
		<div class="flex flex-wrap items-center justify-between gap-4">
			<div class="flex flex-wrap items-center gap-3">
				<!-- Segmented Window Selector -->
				<div
					role="group"
					aria-label="Duplicate time window"
					class="inline-flex items-center rounded-lg border border-[var(--fs-line)] bg-[#0b0e13] p-1"
				>
					{#each DUPLICATE_WINDOW_PRESETS as preset (preset.seconds)}
						<button
							type="button"
							aria-pressed={windowSeconds === preset.seconds}
							onclick={() => selectWindow(preset.seconds)}
							class="cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium transition-colors {windowSeconds ===
							preset.seconds
								? 'bg-[var(--fs-accent)] font-semibold text-[var(--fs-accent-ink)]'
								: 'text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
						>
							{preset.label}
						</button>
					{/each}
				</div>

				<!-- Rescan / Stop Controls -->
				{#if scanning}
					<button
						type="button"
						onclick={stopScan}
						class="fs-btn-danger-ghost !px-3.5 !py-2 !text-sm"
					>
						Stop scan
					</button>
				{:else}
					<button
						type="button"
						onclick={() => void startScan(windowSeconds)}
						class="fs-btn-primary !py-2 !text-sm"
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 20 20"
							fill="none"
							stroke="currentColor"
							stroke-width="1.9"
							class="h-4 w-4"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M16.5 10a6.5 6.5 0 1 1-1.6-4.27M16.5 4v3.5H13"
							/>
						</svg>
						<span>{hasScannedOnce ? 'Rescan history' : 'Scan history'}</span>
					</button>
				{/if}
			</div>

			<!-- Quiet Text Summary -->
			<p class="fs-meta fs-tabular text-[var(--fs-muted)]" role="status" aria-live="polite">
				{#if scanning}
					Scanning {scannedCount.toLocaleString()}
					{#if totalScrobbles > 0}
						/ {totalScrobbles.toLocaleString()}
					{/if}
					plays · {clusters.length}
					{clusters.length === 1 ? 'group' : 'groups'} found
				{:else if scanStopped}
					Scan stopped at {scannedCount.toLocaleString()} plays · {clusters.length} duplicate
					{clusters.length === 1 ? 'group' : 'groups'} found
				{:else}
					{clusters.length} duplicate {clusters.length === 1 ? 'group' : 'groups'} found ·
					{totalExtraPlaysFound} extra {totalExtraPlaysFound === 1 ? 'play' : 'plays'}
				{/if}
			</p>
		</div>

		{#if scanning}
			<div class="mt-3">
				<div
					class="h-1.5 w-full overflow-hidden rounded-full bg-[var(--fs-surface-raised)]"
					role="progressbar"
					aria-label="Scan progress"
					aria-valuenow={scanProgressPct}
					aria-valuemin={0}
					aria-valuemax={100}
				>
					<div
						class="fs-progress-bar-fill h-full rounded-full bg-[var(--fs-accent)] transition-all duration-200"
						style={`width: ${Math.max(4, scanProgressPct)}%`}
					></div>
				</div>
			</div>
		{/if}
	</section>

	{#if scanError}
		<div
			role="alert"
			class="mb-6 rounded-xl border border-[var(--fs-danger-border)] bg-[var(--fs-danger)]/10 px-4 py-3 text-sm text-[var(--fs-danger)]"
		>
			{scanError}
		</div>
	{/if}

	{#if lastCleanupBanner}
		<div
			role="status"
			class="mb-6 rounded-xl border border-[var(--fs-accent)]/40 bg-[var(--fs-accent)]/10 px-4 py-3 text-sm text-[var(--fs-ink)]"
		>
			{lastCleanupBanner}
		</div>
	{/if}

	<!-- Asymmetric Two-Column Layout -->
	<div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
		<!-- Left Column: Grouped Duplicate Cluster Panels (8 cols) -->
		<div class="flex flex-col gap-5 lg:col-span-8">
			{#if clusters.length > 0}
				<div class="flex items-center justify-between gap-3 px-1">
					<p class="fs-meta text-[var(--fs-muted)]">
						Choose which play to keep in each group, or uncheck a group to skip it.
					</p>
					<button
						type="button"
						onclick={toggleAllClusters}
						class="fs-meta fs-link shrink-0 cursor-pointer"
					>
						{allSelected ? 'Deselect all' : 'Select all'}
					</button>
				</div>

				{#each clusters as cluster (cluster.id)}
					{@const isIncluded = Boolean(includedByClusterId[cluster.id])}
					{@const selectedKeeperId = keeperByClusterId[cluster.id] ?? cluster.suggestedKeeperId}
					{@const keeperPlay =
						cluster.plays.find((p) => p.id === selectedKeeperId) ?? cluster.plays[0]}
					{@const donorPlays = cluster.plays.filter((p) => p.id !== keeperPlay.id)}
					{@const mergePlan = getMergePlanForCluster(keeperPlay, donorPlays)}

					<article
						class="fs-panel overflow-hidden transition-opacity {isIncluded ? '' : 'opacity-65'}"
					>
						<!-- Cluster Header -->
						<div
							class="flex items-center justify-between gap-4 border-b border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/65 px-5 py-3.5"
						>
							<label class="flex min-w-0 cursor-pointer items-center gap-3">
								<input
									type="checkbox"
									checked={isIncluded}
									onchange={(e) => {
										includedByClusterId = {
											...includedByClusterId,
											[cluster.id]: e.currentTarget.checked
										};
									}}
									class="h-[18px] w-[18px] shrink-0 cursor-pointer rounded accent-[var(--fs-accent)]"
								/>
								<span class="truncate text-base font-semibold text-[var(--fs-ink)]">
									{cluster.trackName} — {cluster.artistName}
								</span>
							</label>
							<span class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
								{formatDurationSpan(cluster.spanMs)}
							</span>
						</div>

						<!-- Scrobble Rows -->
						<div class="divide-y divide-[var(--fs-line)]/70">
							{#each cluster.plays as play (play.id)}
								{@const isKeeper = play.id === keeperPlay.id}
								{@const isSuggested = play.id === cluster.suggestedKeeperId}
								{@const contributedFields =
									isIncluded && mergeMetadata && !isKeeper
										? (mergePlan.byDonorId[play.id] ?? [])
										: []}
								{@const badges = metadataBadgesForPlay(
									play,
									contributedFields.map((fieldKey) => MERGEABLE_FIELD_LABELS[fieldKey])
								)}

								<label
									class="block cursor-pointer px-5 py-3.5 transition-colors {isKeeper
										? 'border-l-2 border-l-[var(--fs-accent)] bg-[var(--fs-accent)]/[0.06]'
										: isIncluded
											? 'bg-[var(--fs-danger)]/[0.08] hover:bg-[var(--fs-danger)]/[0.13]'
											: 'bg-transparent hover:bg-[var(--fs-surface-raised)]/40'}"
								>
									<div class="flex items-start gap-3">
										<input
											type="radio"
											name={`keeper-${cluster.id}`}
											checked={isKeeper}
											onchange={() => {
												keeperByClusterId = {
													...keeperByClusterId,
													[cluster.id]: play.id
												};
											}}
											class="mt-0.5 h-[18px] w-[18px] shrink-0 cursor-pointer accent-[var(--fs-accent)]"
										/>
										<div class="min-w-0 flex-1">
											<div class="flex flex-wrap items-center justify-between gap-2">
												<div class="flex flex-wrap items-center gap-2.5">
													{#if isKeeper}
														<span
															class="inline-flex items-center rounded-full bg-[var(--fs-accent)]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--fs-accent)]"
														>
															{isSuggested ? 'Suggested keeper' : 'Keeper'}
														</span>
													{:else if isIncluded}
														<span
															class="inline-flex items-center rounded-full bg-[var(--fs-danger)]/20 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--fs-danger)]"
														>
															Will delete
														</span>
													{:else}
														<span
															class="inline-flex items-center rounded-full bg-[var(--fs-surface-raised)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--fs-muted)]"
														>
															Skipped
														</span>
													{/if}
													<span
														class="fs-meta fs-tabular {isKeeper
															? 'text-[var(--fs-ink)]'
															: 'text-[var(--fs-muted)]'}"
													>
														{formatPlayTimestamp(play.listenedAt)}
													</span>
												</div>
												<span class="fs-meta text-[var(--fs-muted)]">
													{formatScrobbleSource(play.source)}
												</span>
											</div>

											<div
												class="fs-meta mt-2 flex flex-wrap items-center gap-2 text-[var(--fs-muted)]"
											>
												<span class={play.albumName ? 'text-[var(--fs-ink)]' : ''}>
													{play.albumName || 'Missing album'}
												</span>
												{#if badges.length > 0 || contributedFields.length > 0}
													<span aria-hidden="true" class="text-[var(--fs-line)]">·</span>
												{/if}
												{#each badges as badge (badge)}
													<span
														class="rounded bg-[var(--fs-surface-raised)] px-2 py-0.5 text-[11px] font-medium text-[var(--fs-muted)]"
													>
														{badge}
													</span>
												{/each}
												{#each contributedFields as fieldKey (fieldKey)}
													<span
														class="inline-flex items-center gap-1 rounded bg-[var(--fs-accent)]/12 px-2 py-0.5 text-[11px] font-semibold text-[var(--fs-accent)]"
													>
														<svg
															aria-hidden="true"
															viewBox="0 0 16 16"
															fill="none"
															stroke="currentColor"
															stroke-width="1.75"
															class="h-3 w-3"
														>
															<path
																stroke-linecap="round"
																stroke-linejoin="round"
																d="M8 13V4M4.5 7.5 8 4l3.5 3.5"
															/>
														</svg>
														{MERGEABLE_FIELD_LABELS[fieldKey]}
													</span>
												{/each}
											</div>
										</div>
									</div>
								</label>
							{/each}
						</div>
					</article>
				{/each}
			{:else if scanning}
				<div class="fs-panel px-6 py-10 text-center">
					<p class="fs-body font-medium text-[var(--fs-ink)]">Scanning your listening history…</p>
					<p class="fs-meta mt-1 text-[var(--fs-muted)]">
						Checking for overlapping plays by MusicBrainz recording ID, ISRC, or normalized track
						within {windowSeconds}s.
					</p>
				</div>
			{:else}
				<div class="fs-panel px-6 py-10 text-center">
					<p class="fs-h2">No duplicate plays found</p>
					<p class="fs-body mt-2 text-[var(--fs-muted)]">
						{#if totalScrobbles === 0}
							You don't have any scrobbles yet. Once you log or import plays, you can scan for
							duplicates here.
						{:else}
							No overlapping plays were found within {windowSeconds === 120
								? '120 seconds'
								: `${Math.round(windowSeconds / 60)} minutes`}. Try widening the window to 5m or 10m
							to catch timestamp drift between players.
						{/if}
					</p>
				</div>
			{/if}
		</div>

		<!-- Right Column: Sticky Cleanup Summary Card (4 cols) -->
		<aside class="lg:sticky lg:top-20 lg:col-span-4">
			<div class="fs-panel p-6 shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
				<h2 class="fs-h2">Cleanup summary</h2>

				<!-- Plain Counts -->
				<div class="mt-5 space-y-3 border-b border-[var(--fs-line)] pb-5 text-sm">
					<div class="flex items-center justify-between gap-3">
						<span class="shrink-0 text-[var(--fs-muted)]">Plays to keep</span>
						<span class="fs-tabular text-right font-semibold text-[var(--fs-ink)]">
							{selectedKeepCount}
							{selectedKeepCount === 1 ? 'play' : 'plays'} to keep
						</span>
					</div>
					<div class="flex items-center justify-between gap-3">
						<span class="shrink-0 text-[var(--fs-muted)]">Plays to delete</span>
						<span class="fs-tabular text-right font-semibold text-[var(--fs-danger)]">
							{selectedDeleteCount}
							{selectedDeleteCount === 1 ? 'play' : 'plays'} to delete
						</span>
					</div>
					<div class="flex items-center justify-between gap-3">
						<span class="shrink-0 text-[var(--fs-muted)]">Metadata to merge</span>
						<span class="fs-tabular text-right font-semibold text-[var(--fs-accent)]">
							{selectedMergeFieldCount} metadata
							{selectedMergeFieldCount === 1 ? 'field' : 'fields'} to merge
						</span>
					</div>
				</div>

				<!-- Merge Toggle -->
				<div class="border-b border-[var(--fs-line)] py-5">
					<label class="flex cursor-pointer items-start gap-3">
						<input
							type="checkbox"
							bind:checked={mergeMetadata}
							class="mt-0.5 h-[18px] w-[18px] shrink-0 cursor-pointer rounded accent-[var(--fs-accent)]"
						/>
						<div>
							<span class="block text-sm font-medium text-[var(--fs-ink)]">
								Merge missing metadata into kept play
							</span>
							<span class="fs-meta mt-1 block text-[var(--fs-muted)]">
								Fills blank album, MusicBrainz ID, ISRC, and origin URL fields on kept plays before
								deleting extras.
							</span>
						</div>
					</label>
				</div>

				<!-- Primary Action -->
				<div class="pt-5">
					<button
						type="button"
						onclick={openCleanupDialog}
						disabled={selectedDeleteCount === 0 || scanning}
						class="fs-btn-primary w-full"
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 20 20"
							fill="none"
							stroke="currentColor"
							stroke-width="1.8"
							class="h-4 w-4"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M4 16h12M6.5 13l7-7a1.5 1.5 0 0 0-2.12-2.12l-7 7L4 13.5l2.5-.5Z"
							/>
						</svg>
						<span>
							{#if mergeMetadata}
								Merge &amp; clean {selectedDeleteCount}
								{selectedDeleteCount === 1 ? 'play' : 'plays'}
							{:else}
								Clean {selectedDeleteCount} {selectedDeleteCount === 1 ? 'play' : 'plays'}
							{/if}
						</span>
					</button>
					<p class="fs-meta mt-3 text-center text-[var(--fs-muted)]">
						Deletes in batches of 200 and syncs removals to ActivityPub and ATProto.
					</p>
				</div>
			</div>
		</aside>
	</div>
</main>

<DuplicateCleanupDialog
	open={dialogOpen}
	items={reviewItems}
	{mergeMetadata}
	progress={cleanupProgress}
	onToggleMerge={(next: boolean) => {
		mergeMetadata = next;
	}}
	onConfirm={executeCleanup}
	onStop={stopCleanup}
	onClose={closeCleanupDialog}
/>
