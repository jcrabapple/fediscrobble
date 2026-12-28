<script lang="ts">
	import { beforeNavigate } from '$app/navigation';
	import { announcePolite } from '#lib/announcer.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';
	import {
		announceImportStateTransition,
		formatImportReadinessAnnouncement,
		IMPORT_SOURCE_TABS,
		resolveImportTabKeydown,
		type ImportMode,
		type ImportRunState
	} from '#lib/history-importer-a11y';
	import {
		buildImportBatches,
		DEFAULT_IMPORT_BATCH_SIZE,
		IMPORT_FORMAT_LABELS,
		parseImportArchive,
		type DetectedImportFormat,
		type ImportFormat,
		type NormalizedListen,
		type ValidationIssue
	} from '#lib/import-parsers';

	type Visibility = 'public' | 'unlisted' | 'followers';
	type RunState = ImportRunState;

	interface Props {
		defaultVisibility: Visibility;
		onImportComplete?: () => Promise<void> | void;
	}

	let { defaultVisibility, onImportComplete }: Props = $props();

	let importMode = $state<ImportMode>('files');
	let selectedFormat = $state<ImportFormat>('auto');
	let visibility = $state<Visibility>('public');
	let syncedDefaultVis = $state<Visibility | null>(null);

	$effect(() => {
		if (syncedDefaultVis !== defaultVisibility) {
			syncedDefaultVis = defaultVisibility;
			visibility = defaultVisibility;
		}
	});

	// File mode state
	let selectedFiles = $state<File[]>([]);
	let fileInputEl = $state<HTMLInputElement | null>(null);
	let detectedFormats = $state<DetectedImportFormat[]>([]);
	let parsedBatches = $state<NormalizedListen[][]>([]);
	let totalParsedListens = $state(0);
	let parseSkipped = $state(0);
	let validationIssues = $state<ValidationIssue[]>([]);
	let nextBatchIndex = $state(0);

	// Last.fm API mode state
	let lastfmUsername = $state('');
	let lastfmApiKey = $state('');
	let apiCurrentPage = $state(1);
	let apiTotalPages = $state<number | null>(null);
	let apiTotalTracks = $state<number | null>(null);
	let apiCompletedPages = $state(0);

	// Shared progress & control state
	let runState = $state<RunState>('idle');
	let importedCount = $state(0);
	let duplicateCount = $state(0);
	let serverInvalidCount = $state(0);
	let statusMessage = $state<{ text: string; isError: boolean } | null>(null);
	let backoffNotice = $state<string | null>(null);

	let cancelRequested = false;
	let activeAbortController: AbortController | null = null;

	const isRunning = $derived(runState === 'running' || runState === 'parsing');
	const totalSkippedCount = $derived(
		(importMode === 'files' ? parseSkipped : 0) + serverInvalidCount
	);

	const progressPercent = $derived.by(() => {
		if (importMode === 'files') {
			if (parsedBatches.length === 0) return 0;
			return Math.min(100, Math.round((nextBatchIndex / parsedBatches.length) * 100));
		}
		if (!apiTotalPages || apiTotalPages <= 0) {
			return runState === 'completed' ? 100 : 0;
		}
		return Math.min(100, Math.round((apiCompletedPages / apiTotalPages) * 100));
	});

	const progressLabel = $derived.by(() => {
		if (importMode === 'files') {
			if (parsedBatches.length === 0) return '';
			return `Batch ${Math.min(nextBatchIndex, parsedBatches.length)} of ${parsedBatches.length} (${totalParsedListens.toLocaleString()} plays)`;
		}
		if (apiTotalPages !== null) {
			const tracksSuffix =
				apiTotalTracks !== null && apiTotalTracks > 0
					? ` · ${apiTotalTracks.toLocaleString()} plays on Last.fm`
					: '';
			return `Page ${Math.min(apiCompletedPages, apiTotalPages)} of ${apiTotalPages}${tracksSuffix}`;
		}
		return `Fetching page ${apiCurrentPage}…`;
	});

	// Warn before closing tab or reloading while an import is actively running
	$effect(() => {
		if (!isRunning) return;
		const handleBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = '';
		};
		window.addEventListener('beforeunload', handleBeforeUnload);
		return () => {
			window.removeEventListener('beforeunload', handleBeforeUnload);
		};
	});

	// Warn before in-app SvelteKit navigation while an import is actively running
	beforeNavigate(({ cancel }) => {
		if (!isRunning) return;
		const leave = window.confirm(
			'An import is still in progress. Leaving this page will stop remaining batches (already-imported plays are saved). Leave anyway?'
		);
		if (!leave) {
			cancel();
		} else {
			cancelImport();
		}
	});

	async function parseJsonSafe<T>(res: Response): Promise<Partial<T> & { message?: string }> {
		try {
			return (await res.json()) as Partial<T> & { message?: string };
		} catch {
			return {};
		}
	}

	function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			if (signal.aborted) {
				reject(new DOMException('Aborted', 'AbortError'));
				return;
			}
			const timer = setTimeout(() => {
				signal.removeEventListener('abort', onAbort);
				resolve();
			}, ms);
			const onAbort = () => {
				clearTimeout(timer);
				reject(new DOMException('Aborted', 'AbortError'));
			};
			signal.addEventListener('abort', onAbort, { once: true });
		});
	}

	function resetRunProgress() {
		runState = 'idle';
		importedCount = 0;
		duplicateCount = 0;
		serverInvalidCount = 0;
		nextBatchIndex = 0;
		apiCurrentPage = 1;
		apiTotalPages = null;
		apiTotalTracks = null;
		apiCompletedPages = 0;
		statusMessage = null;
		backoffNotice = null;
	}

	async function parseSelectedFiles(files: File[]) {
		selectedFiles = files;
		resetRunProgress();
		detectedFormats = [];
		parsedBatches = [];
		totalParsedListens = 0;
		parseSkipped = 0;
		validationIssues = [];

		if (files.length === 0) return;

		runState = 'parsing';
		announceImportStateTransition('parsing');
		try {
			const allListens: NormalizedListen[] = [];
			const formats: DetectedImportFormat[] = [];
			const issues: ValidationIssue[] = [];
			let skipped = 0;

			for (const file of files) {
				const text = await file.text();
				const parsed = parseImportArchive(text, selectedFormat, file.name);
				if (!formats.includes(parsed.format)) {
					formats.push(parsed.format);
				}
				allListens.push(...parsed.listens);
				skipped += parsed.skipped;
				for (const issue of parsed.issues) {
					if (issues.length < 50) {
						issues.push(issue);
					}
				}
			}

			detectedFormats = formats;
			parseSkipped = skipped;
			validationIssues = issues;
			totalParsedListens = allListens.length;
			parsedBatches = buildImportBatches(allListens, { maxItems: DEFAULT_IMPORT_BATCH_SIZE });
			runState = 'idle';

			if (allListens.length === 0) {
				statusMessage = {
					text: 'No valid plays were found in the selected file(s). Check the format selector or validation details below.',
					isError: true
				};
			} else {
				announcePolite(
					formatImportReadinessAnnouncement({
						playCount: allListens.length,
						batchCount: parsedBatches.length,
						skippedCount: skipped
					})
				);
			}
		} catch (err) {
			runState = 'idle';
			statusMessage = {
				text: err instanceof Error ? err.message : 'Failed to parse archive file(s)',
				isError: true
			};
		}
	}

	async function handleFileChange(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const files = input.files ? Array.from(input.files) : [];
		await parseSelectedFiles(files);
	}

	async function handleFormatChange() {
		if (selectedFiles.length > 0 && !isRunning) {
			await parseSelectedFiles(selectedFiles);
		}
	}

	function cancelImport() {
		cancelRequested = true;
		backoffNotice = null;
		if (activeAbortController) {
			activeAbortController.abort();
		}
	}

	async function runFileBatches(startIndex: number) {
		if (parsedBatches.length === 0) {
			statusMessage = { text: 'Choose one or more export files first.', isError: true };
			return;
		}

		cancelRequested = false;
		runState = 'running';
		statusMessage = null;
		backoffNotice = null;
		announceImportStateTransition('running', {
			mode: 'files',
			detail: startIndex > 0 ? 'Resuming archive import.' : undefined
		});

		const sourceTag = detectedFormats.length === 1 ? detectedFormats[0] : 'archive-import';

		try {
			for (let idx = startIndex; idx < parsedBatches.length; idx++) {
				if (cancelRequested) {
					runState = 'cancelled';
					const msg = `Import cancelled after ${nextBatchIndex} of ${parsedBatches.length} batches. ${importedCount.toLocaleString()} plays were saved.`;
					statusMessage = { text: msg, isError: false };
					announceImportStateTransition('cancelled', { detail: msg });
					if (importedCount > 0) await onImportComplete?.();
					return;
				}

				const controller = new AbortController();
				activeAbortController = controller;

				let res: Response;
				try {
					res = await fetch('/api/import/batch', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						signal: controller.signal,
						body: JSON.stringify({
							source: sourceTag,
							visibility,
							listens: parsedBatches[idx]
						})
					});
				} catch (err) {
					if (cancelRequested || (err instanceof DOMException && err.name === 'AbortError')) {
						runState = 'cancelled';
						const msg = `Import cancelled. ${importedCount.toLocaleString()} plays already committed remain in your history.`;
						statusMessage = { text: msg, isError: false };
						announceImportStateTransition('cancelled', { detail: msg });
						if (importedCount > 0) await onImportComplete?.();
						return;
					}
					nextBatchIndex = idx;
					runState = 'paused';
					const msg = `Network error on batch ${idx + 1} of ${parsedBatches.length}: ${err instanceof Error ? err.message : 'Connection failed'}. Click Retry to resume.`;
					statusMessage = { text: msg, isError: true };
					announceImportStateTransition('paused', { detail: msg });
					return;
				} finally {
					activeAbortController = null;
				}

				const body = await parseJsonSafe<{
					imported?: number;
					duplicates?: number;
					invalid?: number;
					errors?: string[];
				}>(res);

				if (!res.ok) {
					nextBatchIndex = idx;
					runState = 'paused';
					const msg = `Batch ${idx + 1} failed (${res.status}): ${body.message || 'Server error'}. Click Retry to resume from this batch.`;
					statusMessage = { text: msg, isError: true };
					announceImportStateTransition('paused', { detail: msg });
					return;
				}

				importedCount += body.imported ?? 0;
				duplicateCount += body.duplicates ?? 0;
				serverInvalidCount += body.invalid ?? 0;
				if (body.errors && body.errors.length > 0 && validationIssues.length < 50) {
					for (const msg of body.errors) {
						if (validationIssues.length < 50) {
							validationIssues = [
								...validationIssues,
								{ row: idx + 1, reason: `Batch ${idx + 1}: ${msg}` }
							];
						}
					}
				}
				nextBatchIndex = idx + 1;
			}

			runState = 'completed';
			const msg = `Finished importing ${importedCount.toLocaleString()} plays (${duplicateCount.toLocaleString()} duplicates, ${totalSkippedCount.toLocaleString()} skipped).`;
			statusMessage = { text: msg, isError: false };
			announceImportStateTransition('completed', { detail: msg });
			await onImportComplete?.();
		} finally {
			activeAbortController = null;
		}
	}

	async function runLastFmApiPages(startPage: number) {
		const username = lastfmUsername.trim();
		if (!username) {
			statusMessage = { text: 'Enter a Last.fm username first.', isError: true };
			return;
		}

		cancelRequested = false;
		runState = 'running';
		statusMessage = null;
		backoffNotice = null;
		apiCurrentPage = startPage;
		announceImportStateTransition('running', {
			mode: 'api',
			detail: startPage > 1 ? `Resuming Last.fm import from page ${startPage}.` : undefined
		});

		const maxRateRetries = 3;

		try {
			let page = startPage;
			while (true) {
				if (cancelRequested) {
					runState = 'cancelled';
					const msg = `Last.fm import cancelled after page ${apiCompletedPages}. ${importedCount.toLocaleString()} plays were saved.`;
					statusMessage = { text: msg, isError: false };
					announceImportStateTransition('cancelled', { detail: msg });
					if (importedCount > 0) await onImportComplete?.();
					return;
				}

				apiCurrentPage = page;
				let attempt = 0;
				let pageRes: Response | null = null;
				let pageBody: Partial<{
					page: number;
					totalPages: number;
					totalTracks: number;
					hasMore: boolean;
					imported: number;
					duplicates: number;
					invalid: number;
					retryAfter: number;
				}> & { message?: string } = {};

				while (attempt <= maxRateRetries) {
					const controller = new AbortController();
					activeAbortController = controller;
					try {
						pageRes = await fetch('/api/import/lastfm', {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							signal: controller.signal,
							body: JSON.stringify({
								mode: 'api',
								username,
								apiKey: lastfmApiKey.trim() || undefined,
								page,
								visibility
							})
						});
					} catch (err) {
						if (cancelRequested || (err instanceof DOMException && err.name === 'AbortError')) {
							runState = 'cancelled';
							const msg = `Last.fm import cancelled. ${importedCount.toLocaleString()} plays already saved remain in your history.`;
							statusMessage = { text: msg, isError: false };
							announceImportStateTransition('cancelled', { detail: msg });
							if (importedCount > 0) await onImportComplete?.();
							return;
						}
						runState = 'paused';
						const msg = `Network error on Last.fm page ${page}: ${err instanceof Error ? err.message : 'Connection failed'}. Click Retry to resume.`;
						statusMessage = { text: msg, isError: true };
						announceImportStateTransition('paused', { detail: msg });
						return;
					} finally {
						activeAbortController = null;
					}

					pageBody = await parseJsonSafe(pageRes);

					if (pageRes.status === 429 && attempt < maxRateRetries) {
						attempt += 1;
						const retryAfterSec =
							typeof pageBody.retryAfter === 'number' && pageBody.retryAfter > 0
								? pageBody.retryAfter
								: Math.min(30, 2 ** attempt * 2);
						backoffNotice = `Last.fm rate limit reached — waiting ${retryAfterSec}s before retrying page ${page} (attempt ${attempt}/${maxRateRetries})…`;
						const waitController = new AbortController();
						activeAbortController = waitController;
						try {
							await sleepWithAbort(retryAfterSec * 1000, waitController.signal);
						} catch {
							runState = 'cancelled';
							backoffNotice = null;
							const msg = `Last.fm import cancelled during rate-limit backoff. ${importedCount.toLocaleString()} plays were saved.`;
							statusMessage = { text: msg, isError: false };
							announceImportStateTransition('cancelled', { detail: msg });
							if (importedCount > 0) await onImportComplete?.();
							return;
						} finally {
							activeAbortController = null;
						}
						backoffNotice = null;
						continue;
					}
					break;
				}

				if (!pageRes || !pageRes.ok) {
					runState = 'paused';
					backoffNotice = null;
					const msg = `Last.fm page ${page} failed (${pageRes?.status ?? 'error'}): ${pageBody.message || 'API error'}. Click Retry to resume from page ${page}.`;
					statusMessage = { text: msg, isError: true };
					announceImportStateTransition('paused', { detail: msg });
					return;
				}

				importedCount += pageBody.imported ?? 0;
				duplicateCount += pageBody.duplicates ?? 0;
				serverInvalidCount += pageBody.invalid ?? 0;
				if (typeof pageBody.totalPages === 'number') {
					apiTotalPages = pageBody.totalPages;
				}
				if (typeof pageBody.totalTracks === 'number') {
					apiTotalTracks = pageBody.totalTracks;
				}
				apiCompletedPages = page;

				if (!pageBody.hasMore) {
					break;
				}
				page += 1;
			}

			runState = 'completed';
			backoffNotice = null;
			const msg = `Finished Last.fm API import (${apiCompletedPages} ${apiCompletedPages === 1 ? 'page' : 'pages'}): ${importedCount.toLocaleString()} imported, ${duplicateCount.toLocaleString()} duplicates, ${totalSkippedCount.toLocaleString()} skipped.`;
			statusMessage = { text: msg, isError: false };
			announceImportStateTransition('completed', { detail: msg });
			await onImportComplete?.();
		} finally {
			activeAbortController = null;
		}
	}

	async function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		if (importMode === 'files') {
			importedCount = 0;
			duplicateCount = 0;
			serverInvalidCount = 0;
			nextBatchIndex = 0;
			await runFileBatches(0);
		} else {
			resetRunProgress();
			await runLastFmApiPages(1);
		}
	}

	async function handleRetry() {
		if (importMode === 'files') {
			await runFileBatches(nextBatchIndex);
		} else {
			await runLastFmApiPages(apiCurrentPage);
		}
	}

	function selectImportMode(mode: ImportMode) {
		if (isRunning) return;
		importMode = mode;
		resetRunProgress();
	}

	function handleImportTabKeydown(e: KeyboardEvent, index: number) {
		const nextIndex = resolveImportTabKeydown(e.key, index, IMPORT_SOURCE_TABS.length, isRunning);
		if (nextIndex === null) return;
		e.preventDefault();
		const next = IMPORT_SOURCE_TABS[nextIndex];
		selectImportMode(next.id);
		document.getElementById(`import-source-tab-${next.id}`)?.focus();
	}

	function clearSelection() {
		selectedFiles = [];
		detectedFormats = [];
		parsedBatches = [];
		totalParsedListens = 0;
		parseSkipped = 0;
		validationIssues = [];
		resetRunProgress();
		if (fileInputEl) fileInputEl.value = '';
	}
</script>

<div class="min-w-0">
	<h2 class="fs-h2">Import listening history</h2>
	<p class="fs-meta mt-1 text-[var(--fs-muted)]">
		Import full multi-year archives from Last.fm, ListenBrainz, Spotify, PanoScrobbler, or Maloja.
		Files are parsed locally in your browser and uploaded in 500-play batches without federating to
		followers.
	</p>

	<div class="fs-tablist mt-4" role="tablist" aria-label="Import source">
		{#each IMPORT_SOURCE_TABS as tab, idx (tab.id)}
			<button
				type="button"
				role="tab"
				id={`import-source-tab-${tab.id}`}
				aria-selected={importMode === tab.id}
				aria-controls="import-source-panel"
				tabindex={importMode === tab.id ? 0 : -1}
				disabled={isRunning}
				onclick={() => selectImportMode(tab.id)}
				onkeydown={(e) => handleImportTabKeydown(e, idx)}
				class="fs-tab"
			>
				{tab.label}
			</button>
		{/each}
	</div>

	<div
		id="import-source-panel"
		role="tabpanel"
		aria-labelledby={`import-source-tab-${importMode}`}
		tabindex="0"
		class="mt-4"
	>
		<form onsubmit={handleSubmit} class="space-y-3">
			{#if importMode === 'files'}
				<div>
					<label
						for="import-format-select"
						class="fs-meta mb-1.5 block font-medium text-[var(--fs-ink)]"
					>
						Archive format
					</label>
					<select
						id="import-format-select"
						bind:value={selectedFormat}
						disabled={isRunning}
						onchange={handleFormatChange}
						class="fs-input w-full"
					>
						<option value="auto">Auto-detect format (recommended)</option>
						<option value="lastfm-csv">Last.fm CSV</option>
						<option value="listenbrainz">ListenBrainz JSON / JSONL</option>
						<option value="spotify">Spotify Extended Streaming History JSON</option>
						<option value="panoscrobbler">PanoScrobbler JSON / JSONL</option>
						<option value="maloja">Maloja JSON</option>
						<option value="fediscrobble-portable">FediScrobble Takeout JSON</option>
					</select>
				</div>

				<FormField
					id="history-archive-files"
					label="Export file(s)"
					hint="Select one or multiple files (e.g. multi-year Spotify JSON parts). No 10 MB or 10,000-row limit."
				>
					{#snippet children({ describedby, invalid })}
						<input
							id="history-archive-files"
							bind:this={fileInputEl}
							type="file"
							multiple
							disabled={isRunning}
							accept=".csv,.json,.jsonl,.listens,text/csv,application/json"
							onchange={handleFileChange}
							aria-describedby={describedby}
							aria-invalid={invalid}
							class="fs-meta file:fs-meta block w-full text-[var(--fs-muted)] file:mr-3 file:rounded-lg file:border file:border-[var(--fs-control-border)] file:bg-[var(--fs-surface-raised)] file:px-3 file:py-1.5 file:font-medium file:text-[var(--fs-ink)]"
						/>
					{/snippet}
				</FormField>

				{#if selectedFiles.length > 0 && runState !== 'parsing'}
					<div
						class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-3 text-sm"
					>
						<div class="flex flex-wrap items-center justify-between gap-2">
							<span class="fs-meta font-medium text-[var(--fs-ink)]">
								{selectedFiles.length === 1
									? selectedFiles[0].name
									: `${selectedFiles.length} files selected`}
							</span>
							{#if detectedFormats.length > 0}
								<span class="fs-meta text-[var(--fs-accent)]">
									{detectedFormats.map((f) => IMPORT_FORMAT_LABELS[f]).join(', ')}
								</span>
							{/if}
						</div>
						<p class="fs-meta fs-tabular mt-1 text-[var(--fs-muted)]">
							Ready: <strong class="text-[var(--fs-ink)]">
								{totalParsedListens.toLocaleString()}
							</strong>
							valid plays in {parsedBatches.length}
							{parsedBatches.length === 1 ? 'batch' : 'batches'}{#if parseSkipped > 0}
								· <span class="text-[var(--fs-gold)]">
									{parseSkipped.toLocaleString()} malformed/non-music skipped
								</span>
							{/if}.
						</p>
					</div>
				{/if}
			{:else}
				<div>
					<label
						for="lastfm-api-user"
						class="fs-meta mb-1.5 block font-medium text-[var(--fs-ink)]"
					>
						Last.fm username
					</label>
					<input
						id="lastfm-api-user"
						type="text"
						bind:value={lastfmUsername}
						disabled={isRunning}
						required
						placeholder="your_lastfm_username"
						class="fs-input w-full"
					/>
				</div>
				<FormField
					id="lastfm-api-key"
					label="Last.fm API key (optional if set on server)"
					hint="Fetches your complete Last.fm history page by page with automatic rate-limit backoff."
				>
					{#snippet children({ describedby, invalid })}
						<input
							id="lastfm-api-key"
							type="password"
							bind:value={lastfmApiKey}
							disabled={isRunning}
							aria-describedby={describedby}
							aria-invalid={invalid}
							placeholder="Optional Last.fm API key"
							class="fs-input w-full"
						/>
					{/snippet}
				</FormField>
			{/if}

			<div>
				<label
					for="import-visibility"
					class="fs-meta mb-1.5 block font-medium text-[var(--fs-ink)]"
				>
					Visibility for imported plays
				</label>
				<select
					id="import-visibility"
					bind:value={visibility}
					disabled={isRunning}
					class="fs-input w-full"
				>
					<option value="public">Public (profile &amp; public stats; never federated)</option>
					<option value="unlisted">Unlisted (profile only; never federated)</option>
					<option value="followers">Followers-only (private stats; never federated)</option>
				</select>
			</div>

			<div class="flex flex-wrap items-center gap-2.5 pt-1">
				{#if runState === 'paused'}
					<button type="button" onclick={handleRetry} class="fs-btn-primary">
						{importMode === 'files'
							? `Retry batch ${nextBatchIndex + 1}`
							: `Retry page ${apiCurrentPage}`}
					</button>
					<button type="button" onclick={clearSelection} class="fs-btn-ghost"> Reset </button>
				{:else if isRunning}
					<button type="button" onclick={cancelImport} class="fs-btn-ghost text-[var(--fs-danger)]">
						Cancel import
					</button>
				{:else}
					<button
						type="submit"
						disabled={importMode === 'files' && parsedBatches.length === 0}
						class="fs-btn-primary"
					>
						{importMode === 'files' ? 'Start archive import' : 'Start Last.fm API import'}
					</button>
					{#if importMode === 'files' && selectedFiles.length > 0}
						<button type="button" onclick={clearSelection} class="fs-btn-ghost"> Clear </button>
					{/if}
				{/if}
			</div>
		</form>
	</div>

	{#if runState !== 'idle' || importedCount > 0 || duplicateCount > 0 || serverInvalidCount > 0}
		<div
			class="mt-4 space-y-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-4"
		>
			<div class="flex flex-wrap items-center justify-between gap-2">
				<span class="fs-meta font-medium text-[var(--fs-ink)]">
					{#if runState === 'parsing'}
						Parsing archive files…
					{:else if runState === 'running'}
						Importing… {progressLabel}
					{:else if runState === 'paused'}
						Paused — {progressLabel}
					{:else if runState === 'cancelled'}
						Cancelled — {progressLabel}
					{:else if runState === 'completed'}
						Completed — {progressLabel}
					{:else}
						{progressLabel}
					{/if}
				</span>
				<span class="fs-meta fs-tabular font-semibold text-[var(--fs-accent)]">
					{progressPercent}%
				</span>
			</div>

			<div
				role="progressbar"
				aria-label="Import progress"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={progressPercent}
				aria-valuetext={progressLabel || undefined}
				class="h-2 w-full overflow-hidden rounded-full bg-[var(--fs-line)]"
			>
				<div
					class="h-full rounded-full transition-all duration-200 {runState === 'paused'
						? 'bg-[var(--fs-danger)]'
						: 'bg-[var(--fs-accent)]'}"
					style="width: {progressPercent}%"
				></div>
			</div>

			<div class="grid grid-cols-3 gap-2 text-center">
				<div class="rounded-lg border border-[var(--fs-line)] bg-[var(--fs-surface)] px-2.5 py-2">
					<div class="fs-meta text-[var(--fs-muted)]">Imported</div>
					<div class="fs-body fs-tabular font-semibold text-[var(--fs-accent)]">
						{importedCount.toLocaleString()}
					</div>
				</div>
				<div class="rounded-lg border border-[var(--fs-line)] bg-[var(--fs-surface)] px-2.5 py-2">
					<div class="fs-meta text-[var(--fs-muted)]">Duplicates</div>
					<div class="fs-body fs-tabular font-semibold text-[var(--fs-ink)]">
						{duplicateCount.toLocaleString()}
					</div>
				</div>
				<div class="rounded-lg border border-[var(--fs-line)] bg-[var(--fs-surface)] px-2.5 py-2">
					<div class="fs-meta text-[var(--fs-muted)]">Skipped</div>
					<div
						class="fs-body fs-tabular font-semibold {totalSkippedCount > 0
							? 'text-[var(--fs-gold)]'
							: 'text-[var(--fs-ink)]'}"
					>
						{totalSkippedCount.toLocaleString()}
					</div>
				</div>
			</div>

			<StatusBanner message={backoffNotice} tone="warning" />

			{#if isRunning}
				<p class="fs-meta text-[var(--fs-muted)]">
					Keep this tab open until the import finishes. Already-completed batches are safely saved.
				</p>
			{/if}
		</div>
	{/if}

	<StatusBanner
		message={statusMessage?.text}
		tone={statusMessage?.isError ? 'error' : 'success'}
		class="mt-3"
	/>

	{#if importMode === 'files' && validationIssues.length > 0}
		<details
			class="mt-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-3"
		>
			<summary class="fs-meta cursor-pointer font-medium text-[var(--fs-gold)]">
				Validation summary ({totalSkippedCount.toLocaleString()} skipped
				{totalSkippedCount === 1 ? 'row' : 'rows'}{#if totalSkippedCount > validationIssues.length},
					showing first {validationIssues.length}{/if})
			</summary>
			<ul class="fs-meta mt-2 max-h-40 space-y-1 overflow-y-auto text-[var(--fs-muted)]">
				{#each validationIssues as issue, idx (idx)}
					<li>
						{#if issue.fileName}
							<span class="text-[var(--fs-ink)]">{issue.fileName}</span>
						{/if}
						Row {issue.row}: {issue.reason}
					</li>
				{/each}
			</ul>
		</details>
	{/if}
</div>
