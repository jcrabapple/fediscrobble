<script lang="ts">
	import { tick } from 'svelte';
	import {
		MERGEABLE_FIELD_LABELS,
		getMergePlanForCluster,
		type CleanupProgressState,
		type CleanupReviewItem,
		type MergeableFieldKey
	} from '#lib/duplicates';
	import { formatScrobbleSource } from '#lib/format-source';

	interface Props {
		open: boolean;
		items: CleanupReviewItem[];
		mergeMetadata: boolean;
		progress: CleanupProgressState;
		onToggleMerge: (next: boolean) => void;
		onConfirm: () => void | Promise<void>;
		onStop: () => void;
		onClose: () => void;
	}

	let { open, items, mergeMetadata, progress, onToggleMerge, onConfirm, onStop, onClose }: Props =
		$props();

	let dialogEl = $state<HTMLDialogElement | null>(null);
	let cancelButtonEl = $state<HTMLButtonElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;

	const titleId = 'duplicate-cleanup-dialog-title';
	const bodyId = 'duplicate-cleanup-dialog-body';

	let totalKeep = $derived(items.length);
	let totalDelete = $derived(items.reduce((sum, item) => sum + item.deletes.length, 0));
	let totalMergeFields = $derived.by(() => {
		if (!mergeMetadata) return 0;
		return items.reduce((sum, item) => sum + item.mergeFields.length, 0);
	});
	let progressPct = $derived(
		progress.totalToDelete > 0
			? Math.min(100, Math.round((progress.deletedSoFar / progress.totalToDelete) * 100))
			: 0
	);

	function formatTimestamp(iso: string): string {
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return iso;
		return date.toLocaleString('en-US', {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hour12: false
		});
	}

	function restoreFocus() {
		const target = previouslyFocused;
		previouslyFocused = null;
		if (target && target.isConnected) {
			target.focus();
		}
	}

	$effect(() => {
		const el = dialogEl;
		if (!el) return;

		if (open) {
			if (!el.open) {
				if (!previouslyFocused && document.activeElement instanceof HTMLElement) {
					previouslyFocused = document.activeElement;
				}
				void tick().then(() => {
					if (!open || !dialogEl || dialogEl.open) return;
					dialogEl.showModal();
					if (!dialogEl.contains(document.activeElement)) {
						cancelButtonEl?.focus();
					}
				});
			}
		} else if (el.open) {
			el.close();
		} else if (previouslyFocused) {
			restoreFocus();
		}
	});

	function handleCancelEvent(e: Event) {
		if (progress.phase === 'running') {
			e.preventDefault();
			onStop();
		}
	}

	function handleClose() {
		if (open && progress.phase !== 'running') {
			onClose();
		}
		restoreFocus();
	}

	function handleBackdropClick(e: MouseEvent) {
		if (progress.phase === 'running') return;
		if (e.target !== dialogEl || !dialogEl) return;
		const rect = dialogEl.getBoundingClientRect();
		const clickedOutside =
			e.clientX < rect.left ||
			e.clientX > rect.right ||
			e.clientY < rect.top ||
			e.clientY > rect.bottom;
		if (clickedOutside) {
			onClose();
		}
	}

	function previewMergeFieldsForItem(item: CleanupReviewItem): MergeableFieldKey[] {
		if (!mergeMetadata) return [];
		return getMergePlanForCluster(item.keeper, item.deletes).fields;
	}
</script>

<dialog
	bind:this={dialogEl}
	aria-labelledby={open ? titleId : undefined}
	aria-describedby={open ? bodyId : undefined}
	oncancel={handleCancelEvent}
	onclose={handleClose}
	onclick={handleBackdropClick}
	class="fs-panel m-auto w-[calc(100%-2rem)] max-w-2xl p-0 text-[var(--fs-ink)] backdrop:bg-black/75"
>
	{#if open}
		<div class="border-b border-[var(--fs-line)] px-6 py-4">
			<h2 id={titleId} class="fs-h2">
				{#if progress.phase === 'running'}
					Cleaning duplicate plays
				{:else if progress.phase === 'done'}
					{progress.stopped ? 'Cleanup stopped' : 'Cleanup complete'}
				{:else}
					Review duplicate cleanup
				{/if}
			</h2>
			<p id={bodyId} class="fs-meta mt-1 text-[var(--fs-muted)]">
				{#if progress.phase === 'running'}
					Processing batch {progress.currentBatch} of {progress.totalBatches}. You can stop pending
					batches at any time.
				{:else if progress.phase === 'done'}
					{#if progress.error}
						Cleanup encountered an error after deleting {progress.deletedSoFar}
						{progress.deletedSoFar === 1 ? 'play' : 'plays'}.
					{:else if progress.stopped}
						Stopped pending batches after deleting {progress.deletedSoFar}
						{progress.deletedSoFar === 1 ? 'play' : 'plays'}.
					{:else}
						Removed {progress.deletedSoFar}
						{progress.deletedSoFar === 1 ? 'duplicate play' : 'duplicate plays'}
						{#if progress.mergedPlays > 0}
							and merged {progress.mergedFields}
							{progress.mergedFields === 1 ? 'metadata field' : 'metadata fields'} into
							{progress.mergedPlays}
							{progress.mergedPlays === 1 ? 'kept play' : 'kept plays'}
						{/if}.
					{/if}
				{:else}
					Confirm which plays to keep and delete. Removals run in batches of 200 and sync to
					ActivityPub and ATProto.
				{/if}
			</p>
		</div>

		<div class="space-y-5 px-6 py-5">
			{#if progress.phase === 'review'}
				<div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
					<div
						class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/70 px-3.5 py-2.5"
					>
						<span class="fs-meta block text-[var(--fs-muted)]">Plays to keep</span>
						<span class="fs-tabular text-base font-semibold text-[var(--fs-ink)]">
							{totalKeep}
						</span>
					</div>
					<div
						class="rounded-xl border border-[var(--fs-danger-border)]/60 bg-[var(--fs-danger)]/[0.08] px-3.5 py-2.5"
					>
						<span class="fs-meta block text-[var(--fs-muted)]">Plays to delete</span>
						<span class="fs-tabular text-base font-semibold text-[var(--fs-danger)]">
							{totalDelete}
						</span>
					</div>
					<div
						class="rounded-xl border border-[var(--fs-accent)]/35 bg-[var(--fs-accent)]/[0.08] px-3.5 py-2.5"
					>
						<span class="fs-meta block text-[var(--fs-muted)]">Metadata to merge</span>
						<span class="fs-tabular text-base font-semibold text-[var(--fs-accent)]">
							{totalMergeFields}
						</span>
					</div>
				</div>

				<label
					class="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/50 px-4 py-3"
				>
					<input
						type="checkbox"
						checked={mergeMetadata}
						onchange={(e) => onToggleMerge(e.currentTarget.checked)}
						class="mt-0.5 h-4 w-4 cursor-pointer rounded accent-[var(--fs-accent)]"
					/>
					<span class="min-w-0">
						<span class="block text-sm font-medium text-[var(--fs-ink)]">
							Merge missing metadata into kept play
						</span>
						<span class="fs-meta mt-0.5 block text-[var(--fs-muted)]">
							Copies non-empty album, MusicBrainz ID, ISRC, duration, artwork link, and origin URL
							values into blank fields on each kept play before deletion. Existing values on the
							keeper are never overwritten.
						</span>
					</span>
				</label>

				<div
					class="max-h-72 space-y-3 overflow-y-auto rounded-xl border border-[var(--fs-line)] bg-[#0d1118] p-3"
				>
					{#each items as item (item.cluster.id)}
						{@const mergedForCluster = previewMergeFieldsForItem(item)}
						<div
							class="rounded-lg border border-[var(--fs-line)]/80 bg-[var(--fs-surface)] px-3.5 py-2.5"
						>
							<p class="truncate text-sm font-semibold text-[var(--fs-ink)]">
								{item.cluster.trackName} — {item.cluster.artistName}
							</p>
							<div class="mt-2 space-y-1.5 text-xs">
								<div class="flex flex-wrap items-center justify-between gap-2">
									<div class="flex flex-wrap items-center gap-2">
										<span
											class="rounded-full bg-[var(--fs-accent)]/15 px-2 py-0.5 font-semibold text-[var(--fs-accent)]"
										>
											Keep
										</span>
										<span class="fs-tabular text-[var(--fs-ink)]">
											{formatTimestamp(item.keeper.listenedAt)}
										</span>
										{#if mergedForCluster.length > 0}
											<span class="text-[var(--fs-accent)]">
												+ {mergedForCluster.map((k) => MERGEABLE_FIELD_LABELS[k]).join(', ')}
											</span>
										{/if}
									</div>
									<span class="text-[var(--fs-muted)]">
										{formatScrobbleSource(item.keeper.source)}
									</span>
								</div>
								{#each item.deletes as del (del.id)}
									<div class="flex flex-wrap items-center justify-between gap-2">
										<div class="flex flex-wrap items-center gap-2">
											<span
												class="rounded-full bg-[var(--fs-danger)]/15 px-2 py-0.5 font-semibold text-[var(--fs-danger)]"
											>
												Delete
											</span>
											<span class="fs-tabular text-[var(--fs-muted)]">
												{formatTimestamp(del.listenedAt)}
											</span>
										</div>
										<span class="text-[var(--fs-muted)]">
											{formatScrobbleSource(del.source)}
										</span>
									</div>
								{/each}
							</div>
						</div>
					{/each}
				</div>
			{:else if progress.phase === 'running'}
				<div class="space-y-3" role="status" aria-live="polite">
					<div class="flex items-center justify-between text-sm">
						<span class="text-[var(--fs-muted)]">
							Batch {progress.currentBatch} of {progress.totalBatches}
						</span>
						<span class="fs-tabular font-semibold text-[var(--fs-ink)]">
							{progress.deletedSoFar} / {progress.totalToDelete} deleted ({progressPct}%)
						</span>
					</div>
					<div
						class="h-2.5 w-full overflow-hidden rounded-full bg-[var(--fs-surface-raised)]"
						role="progressbar"
						aria-valuenow={progressPct}
						aria-valuemin={0}
						aria-valuemax={100}
					>
						<div
							class="fs-progress-bar-fill h-full rounded-full bg-[var(--fs-accent)] transition-all duration-200"
							style={`width: ${progressPct}%`}
						></div>
					</div>
					{#if progress.mergedPlays > 0}
						<p class="fs-meta text-[var(--fs-muted)]">
							Merged {progress.mergedFields}
							{progress.mergedFields === 1 ? 'field' : 'fields'} into {progress.mergedPlays}
							{progress.mergedPlays === 1 ? 'kept play' : 'kept plays'} so far.
						</p>
					{/if}
				</div>
			{:else}
				<div
					class="rounded-xl border px-4 py-3 text-sm {progress.error
						? 'border-[var(--fs-danger-border)] bg-[var(--fs-danger)]/10 text-[var(--fs-danger)]'
						: 'border-[var(--fs-accent)]/40 bg-[var(--fs-accent)]/10 text-[var(--fs-ink)]'}"
					role={progress.error ? 'alert' : 'status'}
				>
					{#if progress.error}
						{progress.error}
					{:else if progress.stopped}
						Cleanup stopped cleanly. {progress.deletedSoFar}
						{progress.deletedSoFar === 1 ? 'play was' : 'plays were'} removed before stopping.
					{:else}
						All selected duplicate clusters have been cleaned. Your profile charts and Recent spins
						now reflect the updated play count.
					{/if}
				</div>
			{/if}
		</div>

		<div
			class="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--fs-line)] px-6 py-4"
		>
			{#if progress.phase === 'review'}
				<button bind:this={cancelButtonEl} type="button" onclick={onClose} class="fs-btn-ghost">
					Cancel
				</button>
				<button
					type="button"
					onclick={() => void onConfirm()}
					disabled={totalDelete === 0}
					class="fs-btn-primary"
				>
					{mergeMetadata ? `Merge & clean ${totalDelete}` : `Clean ${totalDelete}`}
					{totalDelete === 1 ? 'play' : 'plays'}
				</button>
			{:else if progress.phase === 'running'}
				<button
					bind:this={cancelButtonEl}
					type="button"
					onclick={onStop}
					class="fs-btn-danger-ghost !px-4 !py-2 !text-sm"
				>
					Stop cleanup
				</button>
			{:else}
				<button bind:this={cancelButtonEl} type="button" onclick={onClose} class="fs-btn-primary">
					Done
				</button>
			{/if}
		</div>
	{/if}
</dialog>
