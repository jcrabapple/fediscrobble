<script lang="ts">
	import { goto } from '$app/navigation';
	import { tick } from 'svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';

	interface Props {
		isSignedIn?: boolean;
		initialQuery?: string;
	}

	interface SearchActorItem {
		username: string | null;
		handle: string;
		display_name: string;
		avatar_url: string | null;
		url: string;
	}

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
		plays: number;
		url: string;
	}

	interface SearchTagItem {
		tag: string;
		count: number;
		url: string;
	}

	interface SearchResponse {
		query: string;
		scope: 'global' | 'me';
		actors: SearchActorItem[];
		artists: SearchArtistItem[];
		albums: SearchAlbumItem[];
		tracks: SearchTrackItem[];
		tags?: SearchTagItem[];
	}

	interface FlatOption {
		id: string;
		kind: 'actor' | 'artist' | 'album' | 'track' | 'tag' | 'all';
		label: string;
		sublabel: string;
		typeLabel: string;
		url: string;
		coverUrl?: string | null;
		seed?: string;
	}

	let { isSignedIn = false, initialQuery = '' }: Props = $props();

	const RECENT_STORAGE_KEY = 'fs_recent_searches_v1';
	const MAX_RECENT = 5;

	let query = $state('');
	let scope = $state<'global' | 'me'>('global');
	let desktopOpen = $state(false);
	let mobileOpen = $state(false);
	let loading = $state(false);
	let errorMessage = $state<string | null>(null);
	let results = $state<SearchResponse | null>(null);
	let activeIndex = $state(-1);
	let recentSearches = $state<string[]>([]);

	let desktopInputEl = $state<HTMLInputElement | null>(null);
	let mobileInputEl = $state<HTMLInputElement | null>(null);
	let mobileDialogEl = $state<HTMLDialogElement | null>(null);
	let mobileTriggerEl = $state<HTMLButtonElement | null>(null);
	let desktopWrapperEl = $state<HTMLDivElement | null>(null);

	let activeSeq = 0;
	let abortController: AbortController | null = null;
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;

	$effect(() => {
		if (initialQuery && !query) {
			query = initialQuery;
		}
	});

	$effect(() => {
		if (typeof window === 'undefined') return;
		try {
			const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
			if (raw) {
				const parsed = JSON.parse(raw) as unknown;
				if (Array.isArray(parsed)) {
					recentSearches = parsed
						.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
						.slice(0, MAX_RECENT);
				}
			}
		} catch {
			// Ignore storage failures
		}
	});

	$effect(() => {
		if (!isSignedIn && scope === 'me') {
			scope = 'global';
		}
	});

	function saveRecentSearch(term: string) {
		const clean = term.trim();
		if (!clean || typeof window === 'undefined') return;
		const next = [
			clean,
			...recentSearches.filter((s) => s.toLowerCase() !== clean.toLowerCase())
		].slice(0, MAX_RECENT);
		recentSearches = next;
		try {
			window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
		} catch {
			// Ignore storage failures
		}
	}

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

	function scheduleSearch(rawQuery: string, currentScope: 'global' | 'me') {
		clearPendingFetch();
		const trimmed = rawQuery.trim();
		if (!trimmed) {
			results = null;
			loading = false;
			errorMessage = null;
			activeIndex = -1;
			return;
		}

		loading = true;
		errorMessage = null;
		const seq = ++activeSeq;

		debounceTimer = setTimeout(() => {
			void (async () => {
				const controller = new AbortController();
				abortController = controller;
				try {
					const qs = `q=${encodeURIComponent(trimmed)}&scope=${encodeURIComponent(currentScope)}&limit=4`;
					const res = await fetch(`/api/v1/search?${qs}`, {
						signal: controller.signal
					});
					if (!res.ok) {
						throw new Error(`Search failed (${res.status})`);
					}
					const data = (await res.json()) as SearchResponse;
					if (seq !== activeSeq || controller.signal.aborted) return;
					results = data;
					loading = false;
					activeIndex = -1;
				} catch (err) {
					if (controller.signal.aborted || seq !== activeSeq) return;
					loading = false;
					errorMessage = 'Search could not finish. Your query is still here. Try again.';
					void err;
				}
			})();
		}, 250);
	}

	let flatOptions = $derived.by((): FlatOption[] => {
		const trimmed = query.trim();
		if (!trimmed || !results || results.query !== trimmed || results.scope !== scope) {
			return [];
		}

		const opts: FlatOption[] = [];
		for (const actor of results.actors) {
			opts.push({
				id: `actor:${actor.handle}`,
				kind: 'actor',
				label: actor.display_name || actor.handle,
				sublabel: actor.handle,
				typeLabel: 'Listener',
				url: actor.url
			});
		}
		for (const artist of results.artists) {
			opts.push({
				id: `artist:${artist.artist}`,
				kind: 'artist',
				label: artist.artist,
				sublabel: `${artist.plays} ${artist.plays === 1 ? 'spin' : 'spins'}`,
				typeLabel: 'Artist',
				url: artist.url
			});
		}
		for (const album of results.albums) {
			opts.push({
				id: `album:${album.release_id}`,
				kind: 'album',
				label: album.album,
				sublabel: album.artist,
				typeLabel: 'Album',
				url: album.url,
				coverUrl: album.cover_url,
				seed: `${album.artist}:${album.album}`
			});
		}
		for (const track of results.tracks) {
			opts.push({
				id: `track:${track.artist}::${track.track}`,
				kind: 'track',
				label: track.track,
				sublabel: track.album ? `${track.artist} · ${track.album}` : track.artist,
				typeLabel: 'Track',
				url: track.url
			});
		}
		for (const tagItem of results.tags ?? []) {
			opts.push({
				id: `tag:${tagItem.url}`,
				kind: 'tag',
				label: `#${tagItem.tag}`,
				sublabel: `${tagItem.count.toLocaleString()} ${tagItem.count === 1 ? 'tagged item' : 'tagged items'}`,
				typeLabel: 'Tag',
				url: tagItem.url
			});
		}

		const searchParts = [`q=${encodeURIComponent(trimmed)}`];
		if (scope === 'me') searchParts.push('scope=me');
		opts.push({
			id: 'view-all-results',
			kind: 'all',
			label: `View all results for “${trimmed}”`,
			sublabel: scope === 'me' ? 'My library' : 'Global catalog',
			typeLabel: 'Search',
			url: `/search?${searchParts.join('&')}`
		});
		return opts;
	});

	let groupedSections = $derived.by(() => {
		const groups: Array<{
			id: string;
			heading: string;
			items: Array<FlatOption & { flatIndex: number }>;
		}> = [];

		const byKind: Record<FlatOption['kind'], Array<FlatOption & { flatIndex: number }>> = {
			actor: [],
			artist: [],
			album: [],
			track: [],
			tag: [],
			all: []
		};

		flatOptions.forEach((opt, flatIndex) => {
			byKind[opt.kind].push({ ...opt, flatIndex });
		});

		if (byKind.actor.length > 0) {
			groups.push({ id: 'listeners', heading: 'Listeners', items: byKind.actor });
		}
		if (byKind.artist.length > 0) {
			groups.push({ id: 'artists', heading: 'Artists', items: byKind.artist });
		}
		if (byKind.album.length > 0) {
			groups.push({ id: 'albums', heading: 'Albums', items: byKind.album });
		}
		if (byKind.track.length > 0) {
			groups.push({ id: 'tracks', heading: 'Tracks', items: byKind.track });
		}
		if (byKind.tag.length > 0) {
			groups.push({ id: 'tags', heading: 'Tags', items: byKind.tag });
		}
		if (byKind.all.length > 0) {
			groups.push({ id: 'all', heading: 'All results', items: byKind.all });
		}
		return groups;
	});

	let activeOptionId = $derived(
		activeIndex >= 0 && activeIndex < flatOptions.length
			? `${mobileOpen ? 'mobile' : 'desktop'}-search-opt-${activeIndex}`
			: undefined
	);

	function closeDesktop() {
		desktopOpen = false;
		activeIndex = -1;
	}

	async function openMobileDialog() {
		mobileOpen = true;
		activeIndex = -1;
		await tick();
		if (mobileDialogEl && !mobileDialogEl.open) {
			mobileDialogEl.showModal();
		}
		mobileInputEl?.focus();
	}

	async function closeMobileDialog() {
		if (mobileDialogEl?.open) {
			mobileDialogEl.close();
		}
		mobileOpen = false;
		activeIndex = -1;
		await tick();
		if (mobileTriggerEl?.isConnected) {
			mobileTriggerEl.focus();
		}
	}

	function handleInput(val: string) {
		query = val;
		if (!mobileOpen) desktopOpen = true;
		scheduleSearch(val, scope);
	}

	function switchScope(nextScope: 'global' | 'me') {
		if (scope === nextScope) return;
		scope = nextScope;
		if (query.trim()) {
			scheduleSearch(query, nextScope);
		}
	}

	async function navigateToUrl(url: string, termToSave?: string) {
		if (termToSave) saveRecentSearch(termToSave);
		if (mobileDialogEl?.open) {
			mobileDialogEl.close();
		}
		desktopOpen = false;
		mobileOpen = false;
		activeIndex = -1;
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		await goto(url);
	}

	function submitSearchForm(e: SubmitEvent) {
		e.preventDefault();
		const trimmed = query.trim();
		if (!trimmed) return;
		if (activeIndex >= 0 && activeIndex < flatOptions.length) {
			void navigateToUrl(flatOptions[activeIndex].url, trimmed);
			return;
		}
		const searchParts = [`q=${encodeURIComponent(trimmed)}`];
		if (scope === 'me') searchParts.push('scope=me');
		void navigateToUrl(`/search?${searchParts.join('&')}`, trimmed);
	}

	function handleKeydown(e: KeyboardEvent, mode: 'desktop' | 'mobile') {
		const isPopupOpen = mode === 'mobile' ? mobileOpen : desktopOpen;
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			if (mode === 'desktop' && !desktopOpen) desktopOpen = true;
			if (flatOptions.length > 0) {
				activeIndex = (activeIndex + 1) % flatOptions.length;
			}
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			if (mode === 'desktop' && !desktopOpen) desktopOpen = true;
			if (flatOptions.length > 0) {
				activeIndex = activeIndex <= 0 ? flatOptions.length - 1 : activeIndex - 1;
			}
		} else if (e.key === 'Home' && isPopupOpen && flatOptions.length > 0) {
			e.preventDefault();
			activeIndex = 0;
		} else if (e.key === 'End' && isPopupOpen && flatOptions.length > 0) {
			e.preventDefault();
			activeIndex = flatOptions.length - 1;
		} else if (e.key === 'Escape') {
			if (mode === 'desktop' && desktopOpen) {
				e.preventDefault();
				closeDesktop();
				desktopInputEl?.focus();
			} else if (mode === 'mobile' && mobileOpen) {
				e.preventDefault();
				void closeMobileDialog();
			}
		} else if (e.key === 'Tab') {
			if (mode === 'desktop') {
				closeDesktop();
			}
		} else if (e.key === 'Enter' && activeIndex >= 0 && activeIndex < flatOptions.length) {
			e.preventDefault();
			void navigateToUrl(flatOptions[activeIndex].url, query.trim());
		}
	}

	function handleWindowPointerDown(e: PointerEvent) {
		if (
			desktopOpen &&
			desktopWrapperEl &&
			e.target instanceof Node &&
			!desktopWrapperEl.contains(e.target)
		) {
			closeDesktop();
		}
	}

	let hasResultsForCurrentQuery = $derived(
		Boolean(query.trim() && results && results.query === query.trim() && results.scope === scope)
	);
	let showDesktopPopup = $derived(
		desktopOpen && (Boolean(query.trim()) || recentSearches.length > 0 || isSignedIn)
	);
</script>

<svelte:window onpointerdown={handleWindowPointerDown} />

<!-- Desktop inline combobox (240px at wide widths) -->
<div bind:this={desktopWrapperEl} class="relative hidden lg:block">
	<form onsubmit={submitSearchForm} role="search" aria-label="Search FediScrobble">
		<div class="relative w-60">
			<svg
				aria-hidden="true"
				viewBox="0 0 20 20"
				fill="none"
				stroke="currentColor"
				stroke-width="1.75"
				class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--fs-muted)]"
			>
				<circle cx="9" cy="9" r="5.75" />
				<path stroke-linecap="round" d="M13.5 13.5 17 17" />
			</svg>
			<input
				bind:this={desktopInputEl}
				type="search"
				role="combobox"
				aria-label="Search listeners, artists, albums, tracks, or tags"
				aria-autocomplete="list"
				aria-expanded={showDesktopPopup}
				aria-controls="desktop-search-listbox"
				aria-activedescendant={desktopOpen ? activeOptionId : undefined}
				value={query}
				maxlength="100"
				placeholder="Search music, tags, or listeners"
				onfocus={() => {
					desktopOpen = true;
				}}
				oninput={(e) => handleInput(e.currentTarget.value)}
				onkeydown={(e) => handleKeydown(e, 'desktop')}
				class="fs-input fs-meta w-full py-1.5 pr-3 !pl-9"
			/>
		</div>
	</form>

	{#if showDesktopPopup}
		<div
			class="fs-panel absolute right-0 z-50 mt-2 w-96 max-w-[calc(100vw-2rem)] overflow-hidden bg-[var(--fs-surface)] shadow-2xl"
		>
			{#if isSignedIn}
				<div
					class="flex items-center justify-between gap-2 border-b border-[var(--fs-line)] px-3 py-2"
				>
					<span class="fs-meta text-[var(--fs-muted)]">Search scope</span>
					<div class="flex items-center gap-1">
						<button
							type="button"
							aria-pressed={scope === 'global'}
							onclick={() => switchScope('global')}
							class="fs-btn-ghost !min-h-7 !px-2.5 !py-0.5 !text-xs"
						>
							Global
						</button>
						<button
							type="button"
							aria-pressed={scope === 'me'}
							onclick={() => switchScope('me')}
							class="fs-btn-ghost !min-h-7 !px-2.5 !py-0.5 !text-xs"
						>
							My library
						</button>
					</div>
				</div>
			{/if}

			<div class="max-h-[26rem] overflow-y-auto p-2">
				{#if !query.trim()}
					{#if recentSearches.length > 0}
						<div class="px-2 py-1.5">
							<p class="fs-meta font-medium text-[var(--fs-muted)]">Recent searches</p>
							<ul class="mt-1.5 space-y-1">
								{#each recentSearches as term (term)}
									<li>
										<button
											type="button"
											onclick={() => {
												query = term;
												scheduleSearch(term, scope);
												desktopInputEl?.focus();
											}}
											class="fs-meta flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[var(--fs-ink)] hover:bg-[var(--fs-surface-raised)]"
										>
											<span class="truncate">{term}</span>
											<span class="text-[var(--fs-muted)]">Recent</span>
										</button>
									</li>
								{/each}
							</ul>
						</div>
					{:else}
						<p class="fs-meta px-2 py-3 text-[var(--fs-muted)]">
							Type to search listeners, artists, albums, tracks, or tags.
						</p>
					{/if}
				{:else if loading && !hasResultsForCurrentQuery}
					<p class="fs-meta px-2 py-3 text-[var(--fs-muted)]">Searching…</p>
				{:else if errorMessage}
					<div role="status" class="px-2 py-3">
						<p class="fs-meta text-[var(--fs-danger)]">{errorMessage}</p>
						<button
							type="button"
							onclick={() => scheduleSearch(query, scope)}
							class="fs-btn-ghost mt-2 !px-2.5 !py-1 !text-xs"
						>
							Retry search
						</button>
					</div>
				{:else if groupedSections.length > 0}
					<div id="desktop-search-listbox" role="listbox" aria-label="Search suggestions">
						{#each groupedSections as group (group.id)}
							<div
								role="group"
								aria-labelledby={`desktop-group-${group.id}`}
								class="mb-2 last:mb-0"
							>
								<p
									id={`desktop-group-${group.id}`}
									class="px-2 py-1 text-[0.7rem] font-semibold tracking-wider text-[var(--fs-muted)] uppercase"
								>
									{group.heading}
								</p>
								{#each group.items as item (item.id)}
									{@const isSelected = activeIndex === item.flatIndex}
									<button
										id={`desktop-search-opt-${item.flatIndex}`}
										type="button"
										role="option"
										aria-selected={isSelected}
										onclick={() => void navigateToUrl(item.url, query.trim())}
										class="flex w-full items-center justify-between gap-2.5 rounded-lg px-2 py-2 text-left transition-colors {isSelected
											? 'bg-[var(--fs-surface-raised)] ring-1 ring-[var(--fs-accent)]'
											: 'hover:bg-[var(--fs-surface-raised)]'}"
									>
										<div class="flex min-w-0 items-center gap-2.5">
											{#if item.kind === 'album'}
												<AlbumArt
													src={item.coverUrl ?? null}
													alt=""
													seed={item.seed ?? item.label}
													sizeClass="h-8 w-8"
													roundedClass="rounded"
												/>
											{/if}
											<div class="min-w-0">
												<p class="fs-meta truncate font-medium text-[var(--fs-ink)]">
													{item.label}
												</p>
												<p class="truncate text-xs text-[var(--fs-muted)]">{item.sublabel}</p>
											</div>
										</div>
										<span class="shrink-0 text-xs text-[var(--fs-muted)]">{item.typeLabel}</span>
									</button>
								{/each}
							</div>
						{/each}
					</div>
				{/if}
			</div>
		</div>
	{/if}
</div>

<!-- Narrow / tablet Search trigger button (opens full-width search sheet below sticky header) -->
<div class="lg:hidden">
	<button
		bind:this={mobileTriggerEl}
		type="button"
		aria-label="Search"
		aria-expanded={mobileOpen}
		aria-controls="mobile-search-dialog"
		onclick={() => void openMobileDialog()}
		class="fs-btn-ghost min-h-11 min-w-11 gap-1.5 !px-2.5 !py-1.5"
	>
		<svg
			aria-hidden="true"
			viewBox="0 0 20 20"
			fill="none"
			stroke="currentColor"
			stroke-width="1.75"
			class="h-4 w-4 text-[var(--fs-muted)]"
		>
			<circle cx="9" cy="9" r="5.75" />
			<path stroke-linecap="round" d="M13.5 13.5 17 17" />
		</svg>
		<span class="fs-meta hidden sm:inline">Search</span>
	</button>
</div>

{#if mobileOpen}
	<dialog
		bind:this={mobileDialogEl}
		id="mobile-search-dialog"
		aria-label="Search FediScrobble"
		oncancel={(e) => {
			e.preventDefault();
			void closeMobileDialog();
		}}
		class="fixed inset-x-0 top-[var(--fs-header-offset)] bottom-0 m-0 flex h-[calc(100dvh-var(--fs-header-offset))] max-h-none w-full max-w-none flex-col border-0 border-t border-[var(--fs-line)] bg-[var(--fs-bg)]/98 p-4 text-[var(--fs-ink)] backdrop-blur-md backdrop:bg-black/60 lg:hidden"
	>
		<div class="mx-auto flex w-full max-w-2xl flex-1 flex-col overflow-hidden">
			<form onsubmit={submitSearchForm} role="search" class="flex items-center gap-2">
				<div class="relative flex-1">
					<svg
						aria-hidden="true"
						viewBox="0 0 20 20"
						fill="none"
						stroke="currentColor"
						stroke-width="1.75"
						class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--fs-muted)]"
					>
						<circle cx="9" cy="9" r="5.75" />
						<path stroke-linecap="round" d="M13.5 13.5 17 17" />
					</svg>
					<input
						bind:this={mobileInputEl}
						type="search"
						role="combobox"
						aria-label="Search listeners, artists, albums, tracks, or tags"
						aria-autocomplete="list"
						aria-expanded={groupedSections.length > 0}
						aria-controls="mobile-search-listbox"
						aria-activedescendant={activeOptionId}
						value={query}
						maxlength="100"
						placeholder="Search music, tags, or listeners"
						oninput={(e) => handleInput(e.currentTarget.value)}
						onkeydown={(e) => handleKeydown(e, 'mobile')}
						class="fs-input w-full !pl-9"
					/>
				</div>
				<button
					type="button"
					onclick={() => void closeMobileDialog()}
					class="fs-btn-ghost min-h-11 shrink-0"
				>
					Close
				</button>
			</form>

			{#if isSignedIn}
				<div class="mt-3 flex items-center gap-2">
					<span class="fs-meta text-[var(--fs-muted)]">Scope:</span>
					<button
						type="button"
						aria-pressed={scope === 'global'}
						onclick={() => switchScope('global')}
						class="fs-btn-ghost min-h-9 !px-3 !py-1 !text-xs"
					>
						Global
					</button>
					<button
						type="button"
						aria-pressed={scope === 'me'}
						onclick={() => switchScope('me')}
						class="fs-btn-ghost min-h-9 !px-3 !py-1 !text-xs"
					>
						My library
					</button>
				</div>
			{/if}

			<div class="mt-3 flex-1 overflow-y-auto">
				{#if !query.trim()}
					{#if recentSearches.length > 0}
						<p class="fs-meta mb-2 font-medium text-[var(--fs-muted)]">Recent searches</p>
						<ul class="fs-panel divide-y divide-[var(--fs-line)]">
							{#each recentSearches as term (term)}
								<li>
									<button
										type="button"
										onclick={() => {
											query = term;
											scheduleSearch(term, scope);
											mobileInputEl?.focus();
										}}
										class="fs-body flex min-h-11 w-full items-center justify-between px-4 py-2.5 text-left text-[var(--fs-ink)] hover:bg-[var(--fs-surface-raised)]"
									>
										<span class="truncate">{term}</span>
										<span class="fs-meta text-[var(--fs-muted)]">Recent</span>
									</button>
								</li>
							{/each}
						</ul>
					{:else}
						<p class="fs-body py-6 text-[var(--fs-muted)]">
							Type an artist, album, track, tag, or listener handle.
						</p>
					{/if}
				{:else if loading && !hasResultsForCurrentQuery}
					<p class="fs-body py-6 text-[var(--fs-muted)]">Searching…</p>
				{:else if errorMessage}
					<div role="status" class="fs-panel p-4">
						<p class="fs-meta text-[var(--fs-danger)]">{errorMessage}</p>
						<button
							type="button"
							onclick={() => scheduleSearch(query, scope)}
							class="fs-btn-ghost mt-3"
						>
							Retry search
						</button>
					</div>
				{:else if groupedSections.length > 0}
					<div
						id="mobile-search-listbox"
						role="listbox"
						aria-label="Search suggestions"
						class="space-y-4 pb-6"
					>
						{#each groupedSections as group (group.id)}
							<div role="group" aria-labelledby={`mobile-group-${group.id}`}>
								<p
									id={`mobile-group-${group.id}`}
									class="mb-1.5 text-xs font-semibold tracking-wider text-[var(--fs-muted)] uppercase"
								>
									{group.heading}
								</p>
								<div class="fs-panel divide-y divide-[var(--fs-line)] overflow-hidden">
									{#each group.items as item (item.id)}
										{@const isSelected = activeIndex === item.flatIndex}
										<button
											id={`mobile-search-opt-${item.flatIndex}`}
											type="button"
											role="option"
											aria-selected={isSelected}
											onclick={() => void navigateToUrl(item.url, query.trim())}
											class="flex min-h-11 w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left {isSelected
												? 'bg-[var(--fs-surface-raised)]'
												: 'hover:bg-[var(--fs-surface-raised)]'}"
										>
											<div class="flex min-w-0 items-center gap-2.5">
												{#if item.kind === 'album'}
													<AlbumArt
														src={item.coverUrl ?? null}
														alt=""
														seed={item.seed ?? item.label}
														sizeClass="h-9 w-9"
														roundedClass="rounded"
													/>
												{/if}
												<div class="min-w-0">
													<p class="fs-body truncate font-medium text-[var(--fs-ink)]">
														{item.label}
													</p>
													<p class="fs-meta truncate text-[var(--fs-muted)]">{item.sublabel}</p>
												</div>
											</div>
											<span class="fs-meta shrink-0 text-[var(--fs-muted)]">{item.typeLabel}</span>
										</button>
									{/each}
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</div>
		</div>
	</dialog>
{/if}
