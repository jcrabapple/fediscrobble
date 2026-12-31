<script lang="ts">
	interface SearchItem {
		mbid: string;
		title: string;
		artist: string;
		release_name?: string | null;
		release_mbid?: string | null;
		duration_ms?: number | null;
		isrc?: string | null;
		score?: number | null;
	}

	interface LookupRelease {
		mbid: string;
		title: string;
		date?: string | null;
		track_count?: number | null;
	}

	interface LookupResult {
		type: string;
		mbid: string;
		title: string;
		artist: string;
		artists?: Array<{ name: string; mbid: string | null }>;
		isrc?: string | null;
		releases?: LookupRelease[];
	}

	let {
		initialQuery = '',
		idPrefix = 'mb-linker',
		defaultSearchType = 'recording',
		onapply
	}: {
		initialQuery?: string;
		idPrefix?: string;
		defaultSearchType?: 'recording' | 'release' | 'artist';
		onapply: (meta: {
			track?: string;
			artist?: string;
			album?: string;
			recordingMbid?: string;
			releaseMbid?: string;
			isrc?: string;
		}) => void;
	} = $props();

	let searchType = $state<'recording' | 'release' | 'artist'>('recording');
	let searchTypeInitialized = false;
	let query = $state('');
	let pasteValue = $state('');
	let loading = $state(false);
	let errorMessage = $state<string | null>(null);
	let results = $state<SearchItem[]>([]);
	let lookup = $state<LookupResult | null>(null);

	$effect(() => {
		if (!searchTypeInitialized) {
			searchType = defaultSearchType;
			searchTypeInitialized = true;
		}
	});

	$effect(() => {
		if (initialQuery && !query) query = initialQuery;
	});

	async function runSearch() {
		const q = query.trim();
		if (!q || loading) return;
		loading = true;
		errorMessage = null;
		lookup = null;
		try {
			const res = await fetch(
				`/api/v1/musicbrainz/search?type=${searchType}&q=${encodeURIComponent(q)}&limit=8`
			);
			const body = (await res.json()) as { items?: SearchItem[]; error?: string };
			if (!res.ok) {
				errorMessage = body.error ?? 'MusicBrainz search failed.';
				results = [];
			} else {
				results = body.items ?? [];
				if (results.length === 0) errorMessage = 'No MusicBrainz matches.';
			}
		} catch {
			errorMessage = 'Network error while searching MusicBrainz.';
		} finally {
			loading = false;
		}
	}

	async function runLookup(params: { mbid?: string; type?: string; isrc?: string; url?: string }) {
		loading = true;
		errorMessage = null;
		results = [];
		try {
			const parts: string[] = [];
			if (params.mbid) parts.push(`mbid=${encodeURIComponent(params.mbid)}`);
			if (params.type) parts.push(`type=${encodeURIComponent(params.type)}`);
			if (params.isrc) parts.push(`isrc=${encodeURIComponent(params.isrc)}`);
			if (params.url) parts.push(`url=${encodeURIComponent(params.url)}`);
			const res = await fetch(`/api/v1/musicbrainz/lookup?${parts.join('&')}`);
			const body = (await res.json()) as LookupResult & { error?: string };
			if (!res.ok) {
				errorMessage = body.error ?? 'MusicBrainz lookup failed.';
				lookup = null;
			} else {
				lookup = body;
				applyLookup(body, body.releases?.[0]?.mbid ?? null);
			}
		} catch {
			errorMessage = 'Network error while looking up MusicBrainz.';
		} finally {
			loading = false;
		}
	}

	function applyLookup(result: LookupResult, releaseMbid: string | null) {
		onapply({
			track: result.type === 'recording' ? result.title : undefined,
			artist: result.artist,
			album:
				result.type === 'release'
					? result.title
					: result.releases?.find((r) => r.mbid === releaseMbid)?.title,
			recordingMbid: result.type === 'recording' ? result.mbid : undefined,
			releaseMbid: releaseMbid ?? (result.type === 'release' ? result.mbid : undefined),
			isrc: result.isrc ?? undefined
		});
	}

	async function handlePasteLookup() {
		const raw = pasteValue.trim();
		if (!raw || loading) return;
		if (/^https?:\/\//i.test(raw)) {
			await runLookup({ url: raw });
		} else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
			await runLookup({ mbid: raw, type: searchType });
		} else {
			await runLookup({ isrc: raw });
		}
	}

	async function pickResult(item: SearchItem) {
		await runLookup({
			mbid: item.mbid,
			type: searchType === 'recording' ? 'recording' : searchType
		});
	}
</script>

<div class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-4">
	<h3 class="fs-meta font-semibold text-[var(--fs-ink)]">MusicBrainz linker</h3>
	<p class="fs-meta mt-1 text-[var(--fs-muted)]">
		Search MusicBrainz, or paste an MBID, ISRC, or musicbrainz.org URL.
	</p>

	<div class="mt-3 flex flex-wrap items-end gap-2">
		<label class="sr-only" for={`${idPrefix}-type`}>Entity type</label>
		<select id={`${idPrefix}-type`} bind:value={searchType} class="fs-input">
			<option value="recording">Recording</option>
			<option value="release">Release</option>
			<option value="artist">Artist</option>
		</select>
		<label class="sr-only" for={`${idPrefix}-query`}>Search MusicBrainz</label>
		<input
			id={`${idPrefix}-query`}
			type="text"
			bind:value={query}
			placeholder="Artist, album, or track"
			class="fs-input min-w-[180px] flex-1"
		/>
		<button
			type="button"
			class="fs-btn-secondary min-h-11"
			disabled={loading}
			onclick={() => void runSearch()}
		>
			Search
		</button>
	</div>

	<div class="mt-2 flex flex-wrap items-end gap-2">
		<label class="sr-only" for={`${idPrefix}-paste`}>Paste MBID, ISRC, or MusicBrainz URL</label>
		<input
			id={`${idPrefix}-paste`}
			type="text"
			bind:value={pasteValue}
			placeholder="MBID, ISRC (e.g. GBBPW9800012), or musicbrainz.org URL"
			class="fs-input min-w-[220px] flex-1"
		/>
		<button
			type="button"
			class="fs-btn-secondary min-h-11"
			disabled={loading}
			onclick={() => void handlePasteLookup()}
		>
			Look up
		</button>
	</div>

	{#if loading}
		<p class="fs-meta mt-2 text-[var(--fs-muted)]" role="status">Contacting MusicBrainz…</p>
	{/if}
	{#if errorMessage}
		<p class="fs-meta mt-2 text-[var(--fs-danger)]" role="alert">{errorMessage}</p>
	{/if}

	{#if results.length > 0}
		<ul class="mt-3 space-y-1">
			{#each results as item (item.mbid)}
				<li>
					<button
						type="button"
						class="w-full rounded px-2 py-1.5 text-left hover:bg-[var(--fs-surface)]"
						onclick={() => void pickResult(item)}
					>
						<span class="fs-body block truncate">{item.title}</span>
						<span class="fs-meta block truncate text-[var(--fs-muted)]">
							{item.artist}{#if item.release_name}
								· {item.release_name}{/if}
						</span>
					</button>
				</li>
			{/each}
		</ul>
	{/if}

	{#if lookup}
		<div class="mt-3 rounded-lg border border-[var(--fs-line)] p-3">
			<p class="fs-body truncate">{lookup.title} — {lookup.artist}</p>
			<p class="fs-meta text-[var(--fs-muted)]">
				{lookup.type} · <span class="font-mono">{lookup.mbid}</span>
			</p>
			{#if lookup.releases && lookup.releases.length > 0}
				<div class="mt-2">
					<p class="fs-meta font-semibold">Pick a release</p>
					<ul class="mt-1 space-y-1">
						{#each lookup.releases as rel (rel.mbid)}
							<li>
								<button
									type="button"
									class="fs-meta w-full rounded px-2 py-1 text-left hover:bg-[var(--fs-surface)]"
									onclick={() => lookup && applyLookup(lookup, rel.mbid)}
								>
									{rel.title}{#if rel.date}
										· {rel.date}{/if}
								</button>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		</div>
	{/if}
</div>
