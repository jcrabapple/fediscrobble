<script lang="ts">
	import { onDestroy } from 'svelte';
	import { announcePolite } from '#lib/announcer.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import type {
		CatalogEntitySelection,
		CurationEntityType,
		CurationSearchScope
	} from '#lib/curation';

	interface SearchArtistItem {
		artist: string;
		plays: number;
		url: string;
	}

	interface SearchAlbumItem {
		artist: string;
		album: string;
		release_id: string;
		cover_url: string | null;
		plays: number;
		url: string;
	}

	interface SearchTrackItem {
		artist: string;
		track: string;
		album: string;
		cover_url?: string | null;
		plays: number;
		url: string;
	}

	interface SearchResponse {
		query: string;
		scope: CurationSearchScope;
		artists: SearchArtistItem[];
		albums: SearchAlbumItem[];
		tracks: SearchTrackItem[];
	}

	interface PickerOption {
		id: string;
		kind: 'entity' | 'custom';
		label: string;
		sublabel?: string;
		plays?: number;
		coverUrl?: string | null;
		seed?: string;
		entity?: CatalogEntitySelection;
	}

	interface Props {
		id: string;
		entityType: CurationEntityType;
		label?: string;
		placeholder?: string;
		defaultScope?: CurationSearchScope;
		selected?: CatalogEntitySelection | null;
		query?: string;
		disabled?: boolean;
		compact?: boolean;
		inputEl?: HTMLInputElement | null;
		onselect?: (entity: CatalogEntitySelection) => void;
		onclear?: () => void;
		onusecustom?: (queryText: string) => void;
	}

	let {
		id,
		entityType,
		label = 'Search',
		placeholder = '',
		defaultScope = 'me',
		selected = null,
		query = $bindable(''),
		disabled = false,
		compact = false,
		inputEl = $bindable<HTMLInputElement | null>(null),
		onselect,
		onclear,
		onusecustom
	}: Props = $props();

	let scope = $state<CurationSearchScope>('me');
	let scopeInitialized = false;
	$effect(() => {
		if (!scopeInitialized) {
			scope = defaultScope;
			scopeInitialized = true;
		}
	});

	let open = $state(false);
	let loading = $state(false);
	let errorMessage = $state<string | null>(null);
	let results = $state<CatalogEntitySelection[]>([]);
	let lastQuery = $state('');
	let lastScope = $state<CurationSearchScope>('me');
	let lastEntityType = $state<CurationEntityType>('album');
	let activeIndex = $state(-1);
	let wrapperEl = $state<HTMLDivElement | null>(null);

	let activeSeq = 0;
	let abortController: AbortController | null = null;
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;

	const entityPlural = $derived(
		entityType === 'album' ? 'albums' : entityType === 'track' ? 'tracks' : 'artists'
	);

	const resolvedPlaceholder = $derived(
		placeholder ||
			(scope === 'me'
				? `Search ${entityPlural} in your library…`
				: `Search ${entityPlural} in the global catalog…`)
	);

	const listboxId = $derived(`${id}-listbox`);
	const statusId = $derived(`${id}-status`);

	function clearPendingFetch() {
		if (debounceTimer) {
			clearTimeout(debounceTimer);
			debounceTimer = null;
		}
		if (abortController) {
			abortController.abort();
			abortController = null;
		}
	}

	onDestroy(() => {
		clearPendingFetch();
	});

	// Reset cached results when entityType changes
	$effect(() => {
		const currentType = entityType;
		if (currentType !== lastEntityType) {
			clearPendingFetch();
			results = [];
			errorMessage = null;
			loading = false;
			activeIndex = -1;
			lastEntityType = currentType;
			if (open && query.trim()) {
				scheduleSearch(query, scope, currentType);
			}
		}
	});

	function scheduleSearch(
		rawQuery: string,
		currentScope: CurationSearchScope,
		currentType: CurationEntityType
	) {
		clearPendingFetch();
		const trimmed = rawQuery.trim();
		if (!trimmed) {
			results = [];
			loading = false;
			errorMessage = null;
			activeIndex = -1;
			return;
		}

		loading = true;
		errorMessage = null;
		const seq = ++activeSeq;
		const searchApiType =
			currentType === 'album' ? 'albums' : currentType === 'track' ? 'tracks' : 'artists';

		debounceTimer = setTimeout(() => {
			void (async () => {
				const controller = new AbortController();
				abortController = controller;
				try {
					const qs = `q=${encodeURIComponent(trimmed)}&type=${encodeURIComponent(searchApiType)}&scope=${encodeURIComponent(currentScope)}&limit=6`;
					const res = await fetch(`/api/v1/search?${qs}`, {
						signal: controller.signal
					});
					if (!res.ok) {
						throw new Error(`Search failed (${res.status})`);
					}
					const data = (await res.json()) as SearchResponse;
					if (seq !== activeSeq || controller.signal.aborted) return;

					const mapped: CatalogEntitySelection[] = [];
					if (currentType === 'album') {
						for (const a of data.albums ?? []) {
							mapped.push({
								type: 'album',
								title: a.album,
								artist: a.artist,
								releaseId: a.release_id,
								coverUrl: a.cover_url ?? null,
								plays: a.plays,
								url: a.url
							});
						}
					} else if (currentType === 'track') {
						for (const t of data.tracks ?? []) {
							mapped.push({
								type: 'track',
								title: t.track,
								artist: t.artist,
								album: t.album || undefined,
								coverUrl: t.cover_url ?? null,
								plays: t.plays,
								url: t.url
							});
						}
					} else {
						for (const a of data.artists ?? []) {
							mapped.push({
								type: 'artist',
								title: a.artist,
								plays: a.plays,
								url: a.url
							});
						}
					}

					results = mapped;
					lastQuery = trimmed;
					lastScope = currentScope;
					lastEntityType = currentType;
					loading = false;
					activeIndex = mapped.length > 0 ? 0 : -1;

					const scopeName = currentScope === 'me' ? 'your library' : 'the global catalog';
					announcePolite(
						mapped.length === 0
							? `No ${entityPlural} found in ${scopeName} for ${trimmed}.`
							: `${mapped.length} ${mapped.length === 1 ? entityType : entityPlural} found in ${scopeName}.`
					);
				} catch {
					if (controller.signal.aborted || seq !== activeSeq) return;
					loading = false;
					errorMessage = 'Could not search catalog. Try again or use custom text.';
				}
			})();
		}, 220);
	}

	let hasFreshResults = $derived(
		Boolean(
			query.trim() &&
			lastQuery === query.trim() &&
			lastScope === scope &&
			lastEntityType === entityType
		)
	);

	let options = $derived.by((): PickerOption[] => {
		if (!query.trim()) return [];
		const list: PickerOption[] = [];
		if (hasFreshResults) {
			for (let i = 0; i < results.length; i++) {
				const item = results[i];
				const sublabel =
					item.type === 'track' && item.album
						? `${item.artist ?? ''} · ${item.album}`
						: item.artist;
				list.push({
					id: `${id}-opt-${i}`,
					kind: 'entity',
					label: item.title,
					sublabel,
					plays: item.plays,
					coverUrl: item.coverUrl ?? null,
					seed: `${item.artist ?? item.title}:${item.album ?? item.title}`,
					entity: item
				});
			}
		}
		list.push({
			id: `${id}-opt-custom`,
			kind: 'custom',
			label: 'Use custom text (unlinked)'
		});
		return list;
	});

	let showDropdown = $derived(open && query.trim().length > 0);
	let activeOptionId = $derived(
		showDropdown && activeIndex >= 0 && activeIndex < options.length
			? options[activeIndex].id
			: undefined
	);

	function handleInput() {
		if (selected) {
			onclear?.();
		}
		open = true;
		scheduleSearch(query, scope, entityType);
	}

	function setScope(nextScope: CurationSearchScope) {
		if (scope === nextScope) return;
		scope = nextScope;
		announcePolite(
			nextScope === 'me' ? 'Searching your library.' : 'Searching the global catalog.'
		);
		if (query.trim()) {
			open = true;
			scheduleSearch(query, nextScope, entityType);
		}
	}

	function chooseOption(opt: PickerOption) {
		clearPendingFetch();
		open = false;
		activeIndex = -1;
		if (opt.kind === 'custom') {
			announcePolite('Switched to custom unlinked text entry.');
			onusecustom?.(query.trim());
			return;
		}
		if (opt.entity) {
			query =
				opt.entity.artist && opt.entity.type !== 'artist'
					? `${opt.entity.title} — ${opt.entity.artist}`
					: opt.entity.title;
			announcePolite(
				`Selected ${opt.entity.title}${opt.entity.artist ? ` by ${opt.entity.artist}` : ''}.`
			);
			onselect?.(opt.entity);
		}
	}

	function handleClearSelection() {
		query = '';
		results = [];
		open = false;
		activeIndex = -1;
		onclear?.();
		inputEl?.focus();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			if (showDropdown) {
				e.preventDefault();
				e.stopPropagation();
				open = false;
				activeIndex = -1;
			}
			return;
		}

		if (e.key === 'ArrowDown') {
			if (!showDropdown && query.trim()) {
				open = true;
				if (!hasFreshResults && !loading) {
					scheduleSearch(query, scope, entityType);
				}
			}
			if (options.length > 0) {
				e.preventDefault();
				activeIndex = activeIndex < options.length - 1 ? activeIndex + 1 : 0;
			}
			return;
		}

		if (e.key === 'ArrowUp') {
			if (showDropdown && options.length > 0) {
				e.preventDefault();
				activeIndex = activeIndex > 0 ? activeIndex - 1 : options.length - 1;
			}
			return;
		}

		if (e.key === 'Enter' && showDropdown && activeIndex >= 0 && activeIndex < options.length) {
			e.preventDefault();
			chooseOption(options[activeIndex]);
		}
	}

	function handleWindowPointerDown(e: PointerEvent) {
		if (!open) return;
		const target = e.target as Node | null;
		if (target && wrapperEl?.contains(target)) return;
		open = false;
		activeIndex = -1;
	}
</script>

<svelte:window onpointerdown={handleWindowPointerDown} />

<div bind:this={wrapperEl} class="relative min-w-0">
	<div class="mb-1.5 flex flex-wrap items-center justify-between gap-2">
		<label for={id} class="fs-label">{label}</label>
		<div
			role="group"
			aria-label="Catalog scope"
			class="inline-flex rounded-lg border border-[var(--fs-line)] bg-[#0d1118] p-0.5"
		>
			<button
				type="button"
				aria-pressed={scope === 'me'}
				{disabled}
				onclick={() => setScope('me')}
				class="rounded-md px-2.5 py-0.5 text-xs font-medium transition-colors {scope === 'me'
					? 'bg-[var(--fs-surface-raised)] text-[var(--fs-accent)]'
					: 'text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
			>
				My library
			</button>
			<button
				type="button"
				aria-pressed={scope === 'global'}
				{disabled}
				onclick={() => setScope('global')}
				class="rounded-md px-2.5 py-0.5 text-xs font-medium transition-colors {scope === 'global'
					? 'bg-[var(--fs-surface-raised)] text-[var(--fs-accent)]'
					: 'text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
			>
				Global catalog
			</button>
		</div>
	</div>

	<div class="relative">
		<svg
			aria-hidden="true"
			viewBox="0 0 20 20"
			fill="none"
			stroke="currentColor"
			stroke-width="1.75"
			class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--fs-muted)]"
		>
			<circle cx="9" cy="9" r="5.75" />
			<path d="m13.5 13.5 3.5 3.5" stroke-linecap="round" />
		</svg>
		<input
			{id}
			bind:this={inputEl}
			bind:value={query}
			type="text"
			{disabled}
			role="combobox"
			aria-expanded={showDropdown}
			aria-controls={listboxId}
			aria-autocomplete="list"
			aria-haspopup="listbox"
			aria-activedescendant={activeOptionId}
			aria-describedby={statusId}
			autocomplete="off"
			placeholder={resolvedPlaceholder}
			oninput={handleInput}
			onfocus={() => {
				if (query.trim() && !selected) {
					open = true;
					if (!hasFreshResults && !loading) {
						scheduleSearch(query, scope, entityType);
					}
				}
			}}
			onkeydown={handleKeydown}
			class="fs-input w-full !pl-9 {selected ? '!pr-16' : ''}"
		/>
		{#if selected}
			<button
				type="button"
				onclick={handleClearSelection}
				aria-label="Clear selected catalog item"
				class="fs-meta absolute top-1/2 right-2.5 -translate-y-1/2 rounded px-1.5 py-0.5 text-[var(--fs-muted)] hover:text-[var(--fs-ink)]"
			>
				Clear
			</button>
		{/if}
	</div>

	<span id={statusId} class="sr-only" aria-live="polite">
		{#if loading}
			Searching {scope === 'me' ? 'your library' : 'global catalog'}…
		{:else if selected}
			Selected {selected.title}{selected.artist ? ` by ${selected.artist}` : ''} from catalog.
		{/if}
	</span>

	{#if selected && !compact}
		<div
			class="mt-2 flex items-center justify-between gap-3 rounded-lg border border-[var(--fs-accent)]/35 bg-[var(--fs-surface-tint)] px-3 py-2"
		>
			<div class="flex min-w-0 items-center gap-2.5">
				<AlbumArt
					src={selected.coverUrl ?? null}
					alt=""
					seed={`${selected.artist ?? selected.title}:${selected.album ?? selected.title}`}
					sizeClass="h-9 w-9"
					roundedClass="rounded-md"
				/>
				<div class="min-w-0">
					<p class="fs-meta truncate font-semibold text-[var(--fs-ink)]">{selected.title}</p>
					{#if selected.artist && selected.type !== 'artist'}
						<p class="fs-meta truncate text-[var(--fs-muted)]">{selected.artist}</p>
					{/if}
				</div>
			</div>
			<span
				class="shrink-0 rounded border border-[var(--fs-accent)]/30 bg-[var(--fs-surface-raised)] px-2 py-0.5 text-xs font-medium text-[var(--fs-accent)]"
			>
				Catalog match
			</span>
		</div>
	{/if}

	{#if showDropdown}
		<div
			id={listboxId}
			role="listbox"
			aria-label="{entityType} search results"
			class="absolute right-0 left-0 z-30 mt-1.5 overflow-hidden rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface)] shadow-xl"
		>
			{#if loading}
				<p class="fs-meta px-3.5 py-3 text-[var(--fs-muted)]">
					Searching {scope === 'me' ? 'your library' : 'global catalog'}…
				</p>
			{:else if errorMessage}
				<p role="alert" class="fs-meta px-3.5 py-2.5 text-[var(--fs-danger)]">{errorMessage}</p>
			{:else if hasFreshResults && results.length === 0}
				<div class="border-b border-[var(--fs-line)] px-3.5 py-2.5">
					<p class="fs-meta text-[var(--fs-muted)]">
						No matching {entityPlural} in {scope === 'me' ? 'your library' : 'the global catalog'}.
					</p>
					{#if scope === 'me'}
						<button type="button" onclick={() => setScope('global')} class="fs-link fs-meta mt-1">
							Search global catalog instead
						</button>
					{/if}
				</div>
			{/if}

			<div class="divide-y divide-[var(--fs-line)]">
				{#each options as opt, index (opt.id)}
					{#if opt.kind === 'entity'}
						<button
							id={opt.id}
							type="button"
							role="option"
							aria-selected={index === activeIndex}
							onmouseenter={() => (activeIndex = index)}
							onmousedown={(e) => e.preventDefault()}
							onclick={() => chooseOption(opt)}
							class="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors {index ===
							activeIndex
								? 'bg-[var(--fs-surface-raised)]'
								: 'hover:bg-[var(--fs-surface-raised)]/70'}"
						>
							<div class="flex min-w-0 items-center gap-3">
								<AlbumArt
									src={opt.coverUrl ?? null}
									alt=""
									seed={opt.seed ?? opt.label}
									sizeClass="h-10 w-10"
									roundedClass="rounded-lg"
								/>
								<div class="min-w-0">
									<div class="fs-body truncate font-semibold text-[var(--fs-ink)]">
										{opt.label}
									</div>
									{#if opt.sublabel}
										<div class="fs-meta truncate text-[var(--fs-muted)]">{opt.sublabel}</div>
									{/if}
								</div>
							</div>
							{#if typeof opt.plays === 'number'}
								<span class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
									{opt.plays.toLocaleString()}
									{opt.plays === 1 ? 'play' : 'plays'}
								</span>
							{/if}
						</button>
					{:else}
						<button
							id={opt.id}
							type="button"
							role="option"
							aria-selected={index === activeIndex}
							onmouseenter={() => (activeIndex = index)}
							onmousedown={(e) => e.preventDefault()}
							onclick={() => chooseOption(opt)}
							class="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-[var(--fs-accent)] transition-colors {index ===
							activeIndex
								? 'bg-[var(--fs-surface-raised)]'
								: 'bg-[var(--fs-surface-tint)] hover:bg-[var(--fs-surface-raised)]'}"
						>
							<svg
								aria-hidden="true"
								viewBox="0 0 16 16"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								class="h-4 w-4 shrink-0"
							>
								<path d="M2.5 4h7M2.5 7.5h5.5M2.5 11h4" stroke-linecap="round" />
								<path
									d="m10.5 11.5 3-3a1.06 1.06 0 0 0-1.5-1.5l-3 3-.5 2 2-.5Z"
									stroke-linejoin="round"
								/>
							</svg>
							<span>{opt.label}</span>
						</button>
					{/if}
				{/each}
			</div>
		</div>
	{/if}
</div>
