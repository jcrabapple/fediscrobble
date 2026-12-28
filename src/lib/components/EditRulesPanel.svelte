<script lang="ts">
	import { onMount } from 'svelte';

	interface Rule {
		id: string;
		kind: 'exact' | 'regex';
		name: string;
		enabled: boolean;
		priority: number;
		match_artist: string | null;
		match_track: string | null;
		regex_pattern: string | null;
		regex_flags: string;
		regex_fields: string[];
		extract_mode: boolean;
		replace_artist: string | null;
		replace_track: string | null;
		replace_album: string | null;
		match_count: number;
	}

	let rules = $state<Rule[]>([]);
	let loading = $state(true);
	let errorMessage = $state<string | null>(null);
	let statusMessage = $state<string | null>(null);

	let kind = $state<'exact' | 'regex'>('regex');
	let name = $state('');
	let matchArtist = $state('');
	let matchTrack = $state('');
	let matchAlbum = $state('');
	let replaceArtist = $state('');
	let replaceTrack = $state('');
	let replaceAlbum = $state('');
	let regexPattern = $state('');
	let regexFields = $state<string[]>(['track']);
	let extractMode = $state(false);

	let sampleArtist = $state('');
	let sampleTrack = $state('');
	let sampleAlbum = $state('');
	let testResult = $state<{
		matched: boolean;
		before: { artist: string; track: string; album: string };
		after: { artist: string; track: string; album: string };
	} | null>(null);

	async function loadRules() {
		loading = true;
		try {
			const res = await fetch('/api/edit-rules');
			const body = (await res.json()) as { rules?: Rule[]; error?: string };
			if (!res.ok) errorMessage = body.error ?? 'Could not load rules.';
			else rules = body.rules ?? [];
		} catch {
			errorMessage = 'Network error while loading rules.';
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		void loadRules();
	});

	async function createRule() {
		errorMessage = null;
		statusMessage = null;
		const payload: Record<string, unknown> =
			kind === 'exact'
				? {
						kind,
						name: name || undefined,
						match_artist: matchArtist,
						match_track: matchTrack,
						match_album: matchAlbum || undefined,
						replace_artist: replaceArtist || undefined,
						replace_track: replaceTrack || undefined,
						replace_album: replaceAlbum || undefined
					}
				: {
						kind,
						name: name || undefined,
						regex_pattern: regexPattern,
						regex_fields: regexFields,
						extract_mode: extractMode,
						replace_track: replaceTrack,
						replace_album: replaceAlbum
					};
		try {
			const res = await fetch('/api/edit-rules', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const body = (await res.json()) as { rule?: Rule; error?: string };
			if (!res.ok) {
				errorMessage = body.error ?? 'Could not create rule.';
				return;
			}
			statusMessage = 'Rule saved.';
			regexPattern = '';
			name = '';
			matchArtist = '';
			matchTrack = '';
			await loadRules();
		} catch {
			errorMessage = 'Network error while saving rule.';
		}
	}

	async function toggleRule(rule: Rule) {
		await fetch(`/api/edit-rules/${encodeURIComponent(rule.id)}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ enabled: !rule.enabled })
		});
		await loadRules();
	}

	async function deleteRule(rule: Rule) {
		await fetch(`/api/edit-rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE' });
		await loadRules();
	}

	async function testRules() {
		errorMessage = null;
		testResult = null;
		try {
			const res = await fetch('/api/edit-rules/test', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					use_saved_rules: true,
					sample: { artist: sampleArtist, track: sampleTrack, album: sampleAlbum }
				})
			});
			const body = (await res.json()) as {
				matched?: boolean;
				before?: { artist: string; track: string; album: string };
				after?: { artist: string; track: string; album: string };
				error?: string;
			};
			if (!res.ok || !body.before || !body.after) {
				errorMessage = body.error ?? 'Could not test rules.';
				return;
			}
			testResult = { matched: Boolean(body.matched), before: body.before, after: body.after };
		} catch {
			errorMessage = 'Network error while testing rules.';
		}
	}

	async function applyRules() {
		errorMessage = null;
		statusMessage = null;
		try {
			const res = await fetch('/api/edit-rules/apply', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ dry_run: false, limit: 2000 })
			});
			const body = (await res.json()) as {
				scanned?: number;
				matched?: number;
				updated?: number;
				error?: string;
			};
			if (!res.ok) {
				errorMessage = body.error ?? 'Could not apply rules.';
				return;
			}
			statusMessage = `Applied rules: scanned ${body.scanned ?? 0}, matched ${body.matched ?? 0}, updated ${body.updated ?? 0}.`;
			await loadRules();
		} catch {
			errorMessage = 'Network error while applying rules.';
		}
	}

	function toggleField(field: string) {
		regexFields = regexFields.includes(field)
			? regexFields.filter((f) => f !== field)
			: [...regexFields, field];
	}
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->

<section class="space-y-6">
	<div class="fs-panel p-5">
		<h2 class="fs-h2 text-lg">Edit rules</h2>
		<p class="fs-body mt-1 text-[var(--fs-muted)]">
			Remembered exact matches and regex cleanup rules rewrite newly submitted scrobbles before
			deduplication.
		</p>

		{#if loading}
			<p class="fs-meta mt-3 text-[var(--fs-muted)]">Loading rules…</p>
		{:else if rules.length === 0}
			<p class="fs-meta mt-3 text-[var(--fs-muted)]">No edit rules yet.</p>
		{:else}
			<ul class="mt-4 divide-y divide-[var(--fs-line)]">
				{#each rules as rule (rule.id)}
					<li class="flex flex-wrap items-center justify-between gap-3 py-2.5">
						<div class="min-w-0">
							<p class="fs-body truncate">
								{rule.name}
								<span class="fs-meta ml-2 text-[var(--fs-muted)] uppercase">{rule.kind}</span>
								{#if !rule.enabled}
									<span class="fs-meta ml-2 text-[var(--fs-muted)]">(disabled)</span>
								{/if}
							</p>
							<p class="fs-meta truncate text-[var(--fs-muted)]">
								{#if rule.kind === 'regex'}
									<code>{rule.regex_pattern}</code> · {rule.regex_fields.join(', ')}
								{:else}
									{rule.match_artist} — {rule.match_track}
								{/if}
								· {rule.match_count} matches
							</p>
						</div>
						<div class="flex items-center gap-2">
							<button
								type="button"
								class="fs-btn-secondary min-h-9 text-sm"
								onclick={() => void toggleRule(rule)}
							>
								{rule.enabled ? 'Disable' : 'Enable'}
							</button>
							<button
								type="button"
								class="fs-btn-ghost min-h-9 text-sm"
								onclick={() => void deleteRule(rule)}
							>
								Delete
							</button>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</div>

	<div class="fs-panel p-5">
		<h2 class="fs-h2 text-lg">New rule</h2>
		<div class="mt-3 flex flex-wrap gap-2">
			<label class="fs-meta flex items-center gap-2">
				<input type="radio" bind:group={kind} value="regex" /> Regex cleanup
			</label>
			<label class="fs-meta flex items-center gap-2">
				<input type="radio" bind:group={kind} value="exact" /> Exact match
			</label>
		</div>

		<form
			class="mt-4 grid gap-3 sm:grid-cols-2"
			onsubmit={(event) => {
				event.preventDefault();
				void createRule();
			}}
		>
			<label class="fs-meta">
				Name
				<input type="text" bind:value={name} maxlength="120" class="fs-input mt-1 w-full" />
			</label>

			{#if kind === 'exact'}
				<label class="fs-meta">
					Match artist
					<input type="text" bind:value={matchArtist} required class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-meta">
					Match track
					<input type="text" bind:value={matchTrack} required class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-meta">
					Match album (optional)
					<input type="text" bind:value={matchAlbum} class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-meta">
					Replace artist
					<input type="text" bind:value={replaceArtist} class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-meta">
					Replace track
					<input type="text" bind:value={replaceTrack} class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-meta">
					Replace album
					<input type="text" bind:value={replaceAlbum} class="fs-input mt-1 w-full" />
				</label>
			{:else}
				<label class="fs-meta sm:col-span-2">
					Regex pattern
					<input
						type="text"
						bind:value={regexPattern}
						required
						maxlength="200"
						class="fs-input mt-1 w-full font-mono"
					/>
				</label>
				<fieldset class="fs-meta sm:col-span-2">
					<legend>Target fields</legend>
					<div class="mt-1 flex flex-wrap gap-3">
						{#each ['track', 'artist', 'album', 'album_artist'] as field (field)}
							<label class="flex items-center gap-1.5">
								<input
									type="checkbox"
									checked={regexFields.includes(field)}
									onchange={() => toggleField(field)}
								/>
								{field}
							</label>
						{/each}
					</div>
				</fieldset>
				<label class="fs-meta flex items-center gap-2">
					<input type="checkbox" bind:checked={extractMode} /> Extract named groups
				</label>
				<label class="fs-meta">
					Replace track with
					<input type="text" bind:value={replaceTrack} class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-meta">
					Replace album with
					<input type="text" bind:value={replaceAlbum} class="fs-input mt-1 w-full" />
				</label>
			{/if}

			<div class="sm:col-span-2">
				<button type="submit" class="fs-btn-primary min-h-11">Save rule</button>
			</div>
		</form>
	</div>

	<div class="fs-panel p-5">
		<h2 class="fs-h2 text-lg">Test rules</h2>
		<form
			class="mt-3 grid gap-3 sm:grid-cols-3"
			onsubmit={(event) => {
				event.preventDefault();
				void testRules();
			}}
		>
			<label class="fs-meta">
				Sample artist
				<input type="text" bind:value={sampleArtist} class="fs-input mt-1 w-full" />
			</label>
			<label class="fs-meta">
				Sample track
				<input type="text" bind:value={sampleTrack} class="fs-input mt-1 w-full" />
			</label>
			<label class="fs-meta">
				Sample album
				<input type="text" bind:value={sampleAlbum} class="fs-input mt-1 w-full" />
			</label>
			<div class="sm:col-span-3">
				<button type="submit" class="fs-btn-secondary min-h-11">Run dry-run test</button>
			</div>
		</form>

		{#if testResult}
			<div class="mt-4 rounded-lg border border-[var(--fs-line)] p-3">
				<p class="fs-meta">
					{testResult.matched ? 'Rules matched.' : 'No rules matched.'}
				</p>
				<p class="fs-body mt-1">
					{testResult.before.artist} — {testResult.before.track}
					{#if testResult.before.album}
						· {testResult.before.album}{/if}
				</p>
				<p class="fs-body mt-1 text-[var(--fs-accent)]">
					→ {testResult.after.artist} — {testResult.after.track}
					{#if testResult.after.album}
						· {testResult.after.album}{/if}
				</p>
			</div>
		{/if}

		<div class="mt-4 flex flex-wrap items-center gap-3">
			<button type="button" class="fs-btn-secondary min-h-11" onclick={() => void applyRules()}>
				Apply to existing scrobbles
			</button>
			<span class="fs-meta text-[var(--fs-muted)]">Scans up to 2,000 recent scrobbles.</span>
		</div>
	</div>

	<div class="fs-panel p-5">
		<h2 class="fs-h2 text-lg">Bulk hygiene &amp; export</h2>
		<p class="fs-body mt-1 text-[var(--fs-muted)]">
			Download your listening history as spreadsheet-safe CSV or line-delimited JSONL.
		</p>
		<div class="mt-3 flex flex-wrap gap-3">
			<a href="/api/export?format=csv" class="fs-btn-secondary min-h-11">Download CSV</a>
			<a href="/api/export?format=jsonl" class="fs-btn-secondary min-h-11">Download JSONL</a>
		</div>
	</div>

	{#if errorMessage}
		<p class="fs-meta text-[var(--fs-danger)]" role="alert">{errorMessage}</p>
	{/if}
	{#if statusMessage}
		<p class="fs-meta text-[var(--fs-muted)]" role="status">{statusMessage}</p>
	{/if}
</section>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
