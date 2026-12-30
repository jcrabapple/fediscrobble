<script lang="ts">
	import { onMount } from 'svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';
	import {
		REGEX_TARGET_FIELDS,
		SUPPORTED_NAMED_GROUPS,
		buildCreateRulePayload,
		formatApplySummaryBanner,
		formatDryRunPreviewBanner,
		formatSampleLine,
		type DryRunPreviewResult,
		type EditRuleItem,
		type RetroactiveApplySample,
		type RuleSampleFields
	} from '#lib/edit-rules-panel';
	import type { StatusBannerTone } from '#lib/status-banner';

	interface Props {
		applyEditRulesOnImport?: boolean;
	}

	let { applyEditRulesOnImport = false }: Props = $props();

	let rules = $state<EditRuleItem[]>([]);
	let loading = $state(true);
	let banner = $state<{ text: string; tone: StatusBannerTone; key: number } | null>(null);
	let bannerSeq = 0;

	let applyOnImport = $derived(applyEditRulesOnImport);
	let savingImportPref = $state(false);

	let kind = $state<'exact' | 'regex'>('regex');
	let name = $state('');
	let matchArtist = $state('');
	let matchTrack = $state('');
	let matchAlbum = $state('');
	let replaceArtist = $state('');
	let replaceAlbumArtist = $state('');
	let replaceTrack = $state('');
	let replaceAlbum = $state('');
	let regexPattern = $state('');
	let regexFields = $state<string[]>(['track']);
	let extractMode = $state(false);
	let creatingRule = $state(false);

	let pendingRuleActions = $state<Record<string, 'toggle' | 'delete'>>({});

	let sampleArtist = $state('');
	let sampleTrack = $state('');
	let sampleAlbum = $state('');
	let testingRules = $state(false);
	let testResult = $state<{
		matched: boolean;
		before: RuleSampleFields;
		after: RuleSampleFields;
	} | null>(null);

	let previewingApply = $state(false);
	let applyingRules = $state(false);
	let applyPreview = $state<DryRunPreviewResult | null>(null);
	let previewEpoch = 0;
	let loadSeq = 0;

	let confirmAction = $state<{
		title: string;
		body: string;
		confirmLabel: string;
		confirmClass?: string;
		onConfirm: () => Promise<void>;
	} | null>(null);

	let activeRuleCount = $derived(rules.filter((rule) => rule.enabled).length);
	let canApplyPreview = $derived(
		applyPreview !== null && applyPreview.matched > 0 && !previewingApply && !applyingRules
	);

	function setBanner(text: string, tone: StatusBannerTone) {
		bannerSeq += 1;
		banner = { text, tone, key: bannerSeq };
	}

	async function parseJsonSafe<T>(res: Response): Promise<Partial<T> & { error?: string }> {
		try {
			return (await res.json()) as Partial<T> & { error?: string };
		} catch {
			return {};
		}
	}

	function setRulePending(ruleId: string, action: 'toggle' | 'delete' | null) {
		if (action === null) {
			const next = { ...pendingRuleActions };
			delete next[ruleId];
			pendingRuleActions = next;
		} else {
			pendingRuleActions = { ...pendingRuleActions, [ruleId]: action };
		}
	}

	function closeConfirm() {
		confirmAction = null;
	}

	async function runConfirmedAction() {
		const action = confirmAction;
		closeConfirm();
		if (action) {
			await action.onConfirm();
		}
	}

	async function loadRules() {
		const seq = ++loadSeq;
		loading = true;
		try {
			const res = await fetch('/api/edit-rules');
			const body = await parseJsonSafe<{ rules?: EditRuleItem[] }>(res);
			if (seq !== loadSeq) return;
			if (!res.ok) {
				setBanner(body.error ?? 'Could not load edit rules.', 'error');
			} else {
				rules = body.rules ?? [];
			}
		} catch {
			if (seq !== loadSeq) return;
			setBanner('Network error while loading edit rules.', 'error');
		} finally {
			if (seq === loadSeq) {
				loading = false;
			}
		}
	}

	onMount(() => {
		void loadRules();
	});

	async function toggleApplyOnImport() {
		if (savingImportPref) return;
		const previous = applyOnImport;
		const next = !previous;
		applyOnImport = next;
		savingImportPref = true;
		try {
			const res = await fetch('/api/settings/prefs', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ apply_edit_rules_on_import: next })
			});
			const body = await parseJsonSafe<{ apply_edit_rules_on_import?: boolean }>(res);
			if (!res.ok) {
				applyOnImport = previous;
				setBanner(body.error ?? 'Could not update import rule preference.', 'error');
				return;
			}
			applyOnImport =
				typeof body.apply_edit_rules_on_import === 'boolean'
					? body.apply_edit_rules_on_import
					: next;
			setBanner(
				applyOnImport
					? 'Edit rules will automatically run on future history imports.'
					: 'Edit rules will not run automatically during history imports.',
				'success'
			);
		} catch {
			applyOnImport = previous;
			setBanner('Network error while updating import rule preference.', 'error');
		} finally {
			savingImportPref = false;
		}
	}

	async function createRule() {
		if (creatingRule || applyingRules) return;
		creatingRule = true;
		const payload = buildCreateRulePayload({
			kind,
			name,
			matchArtist,
			matchTrack,
			matchAlbum,
			replaceArtist,
			replaceTrack,
			replaceAlbum,
			replaceAlbumArtist,
			regexPattern,
			regexFields,
			extractMode
		});
		try {
			const res = await fetch('/api/edit-rules', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const body = await parseJsonSafe<{ rule?: EditRuleItem }>(res);
			if (!res.ok) {
				setBanner(body.error ?? 'Could not save edit rule.', 'error');
				return;
			}
			previewEpoch += 1;
			applyPreview = null;
			regexPattern = '';
			name = '';
			matchArtist = '';
			matchTrack = '';
			matchAlbum = '';
			replaceArtist = '';
			replaceAlbumArtist = '';
			replaceTrack = '';
			replaceAlbum = '';
			setBanner('Rule saved.', 'success');
			await loadRules();
		} catch {
			setBanner('Network error while saving edit rule.', 'error');
		} finally {
			creatingRule = false;
		}
	}

	async function toggleRule(rule: EditRuleItem) {
		if (pendingRuleActions[rule.id] || applyingRules) return;
		setRulePending(rule.id, 'toggle');
		const nextEnabled = !rule.enabled;
		try {
			const res = await fetch(`/api/edit-rules/${encodeURIComponent(rule.id)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ enabled: nextEnabled })
			});
			const body = await parseJsonSafe<{ rule?: EditRuleItem }>(res);
			if (!res.ok) {
				setBanner(body.error ?? 'Could not update edit rule.', 'error');
				return;
			}
			previewEpoch += 1;
			applyPreview = null;
			setBanner(nextEnabled ? `Enabled "${rule.name}".` : `Disabled "${rule.name}".`, 'success');
			await loadRules();
		} catch {
			setBanner('Network error while updating edit rule.', 'error');
		} finally {
			setRulePending(rule.id, null);
		}
	}

	function requestDeleteRule(rule: EditRuleItem) {
		if (pendingRuleActions[rule.id] || applyingRules) return;
		confirmAction = {
			title: 'Delete edit rule?',
			body: `Remove "${rule.name}" from your saved rules? Existing scrobbles will not be reverted.`,
			confirmLabel: 'Delete rule',
			onConfirm: () => deleteRule(rule)
		};
	}

	async function deleteRule(rule: EditRuleItem) {
		if (pendingRuleActions[rule.id] || applyingRules) return;
		setRulePending(rule.id, 'delete');
		try {
			const res = await fetch(`/api/edit-rules/${encodeURIComponent(rule.id)}`, {
				method: 'DELETE'
			});
			const body = await parseJsonSafe<{ deleted?: boolean }>(res);
			if (!res.ok) {
				setBanner(body.error ?? 'Could not delete edit rule.', 'error');
				return;
			}
			previewEpoch += 1;
			applyPreview = null;
			setBanner(`Deleted "${rule.name}".`, 'success');
			await loadRules();
		} catch {
			setBanner('Network error while deleting edit rule.', 'error');
		} finally {
			setRulePending(rule.id, null);
		}
	}

	async function testRules() {
		if (testingRules) return;
		testingRules = true;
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
			const body = await parseJsonSafe<{
				matched?: boolean;
				before?: RuleSampleFields;
				after?: RuleSampleFields;
			}>(res);
			if (!res.ok || !body.before || !body.after) {
				setBanner(body.error ?? 'Could not test edit rules.', 'error');
				return;
			}
			testResult = { matched: Boolean(body.matched), before: body.before, after: body.after };
		} catch {
			setBanner('Network error while testing edit rules.', 'error');
		} finally {
			testingRules = false;
		}
	}

	async function previewApplyRules() {
		if (previewingApply || applyingRules) return;
		const epoch = previewEpoch;
		previewingApply = true;
		try {
			const res = await fetch('/api/edit-rules/apply', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ dry_run: true, limit: 2000 })
			});
			const body = await parseJsonSafe<{
				scanned?: number;
				matched?: number;
				samples?: RetroactiveApplySample[];
			}>(res);
			if (epoch !== previewEpoch) return;
			if (!res.ok) {
				setBanner(body.error ?? 'Could not preview rule matches.', 'error');
				return;
			}
			const scanned = body.scanned ?? 0;
			const matched = body.matched ?? 0;
			const samples = Array.isArray(body.samples) ? body.samples : [];
			applyPreview = { scanned, matched, samples };
			setBanner(formatDryRunPreviewBanner(scanned, matched), matched > 0 ? 'success' : 'warning');
		} catch {
			if (epoch !== previewEpoch) return;
			setBanner('Network error while previewing rule matches.', 'error');
		} finally {
			previewingApply = false;
		}
	}

	function requestApplyConfirmation() {
		if (!applyPreview || applyPreview.matched === 0 || applyingRules || previewingApply) return;
		const matchedLabel = applyPreview.matched.toLocaleString();
		const scannedLabel = applyPreview.scanned.toLocaleString();
		confirmAction = {
			title: 'Apply edit rules to existing scrobbles?',
			body: `Rewrite ${matchedLabel} matched ${applyPreview.matched === 1 ? 'scrobble' : 'scrobbles'} out of ${scannedLabel} recent scrobbles using your active rules. This updates your listening history in place.`,
			confirmLabel: `Apply ${matchedLabel} ${applyPreview.matched === 1 ? 'change' : 'changes'}`,
			confirmClass: 'fs-btn-primary',
			onConfirm: () => applyRules()
		};
	}

	async function applyRules() {
		if (applyingRules || !applyPreview || applyPreview.matched === 0) return;
		applyingRules = true;
		previewEpoch += 1;
		try {
			const res = await fetch('/api/edit-rules/apply', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ dry_run: false, limit: 2000 })
			});
			const body = await parseJsonSafe<{
				scanned?: number;
				matched?: number;
				updated?: number;
			}>(res);
			if (!res.ok) {
				setBanner(body.error ?? 'Could not apply edit rules.', 'error');
				return;
			}
			applyPreview = null;
			setBanner(
				formatApplySummaryBanner(body.scanned ?? 0, body.matched ?? 0, body.updated ?? 0),
				'success'
			);
			await loadRules();
		} catch {
			setBanner('Network error while applying edit rules.', 'error');
		} finally {
			applyingRules = false;
		}
	}

	function toggleField(field: string) {
		regexFields = regexFields.includes(field)
			? regexFields.filter((f) => f !== field)
			: [...regexFields, field];
	}
</script>

<div class="space-y-6">
	<StatusBanner
		id="edit-rules-status-banner"
		message={banner?.text}
		tone={banner?.tone ?? 'success'}
		variant="box"
		announceKey={banner?.key}
	/>

	<!-- Import preference toggle -->
	<section class="flex items-center justify-between gap-4 border-t border-[var(--fs-line)]/70 pt-5">
		<div class="min-w-0">
			<span
				id="apply-edit-rules-on-import-label"
				class="fs-body block font-medium text-[var(--fs-ink)]"
			>
				Apply edit rules on import
			</span>
			<p id="apply-edit-rules-on-import-desc" class="fs-meta mt-0.5 text-[var(--fs-muted)]">
				Automatically normalize incoming scrobbles from Last.fm, ListenBrainz, and CSV imports.
			</p>
		</div>
		<button
			type="button"
			role="switch"
			aria-checked={applyOnImport}
			aria-labelledby="apply-edit-rules-on-import-label"
			aria-describedby="apply-edit-rules-on-import-desc"
			disabled={savingImportPref}
			onclick={() => void toggleApplyOnImport()}
			class="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fs-accent)] disabled:opacity-55 forced-colors:border forced-colors:border-[ButtonText] {applyOnImport
				? 'border-[var(--fs-accent)] bg-[var(--fs-accent)]'
				: 'border-[var(--fs-control-border)] bg-[var(--fs-line)]'}"
		>
			<span
				class="inline-block h-4 w-4 rounded-full transition-transform duration-150 forced-colors:border forced-colors:border-[ButtonText] forced-colors:bg-[ButtonText] {applyOnImport
					? 'translate-x-6 bg-[var(--fs-accent-ink)]'
					: 'translate-x-1 bg-[var(--fs-muted)]'}"
			></span>
		</button>
	</section>

	<!-- Saved rules list -->
	<section class="border-t border-[var(--fs-line)] pt-6">
		<div class="flex flex-wrap items-baseline justify-between gap-2">
			<div>
				<h2 class="fs-h2">Edit rules</h2>
				<p class="fs-meta mt-1 text-[var(--fs-muted)]">
					Remembered exact matches and regex cleanup rules rewrite newly submitted scrobbles before
					deduplication.
				</p>
			</div>
			{#if !loading}
				<span class="fs-meta fs-tabular text-[var(--fs-muted)]">
					{activeRuleCount} active {activeRuleCount === 1 ? 'rule' : 'rules'}
				</span>
			{/if}
		</div>

		{#if loading}
			<p class="fs-meta mt-4 text-[var(--fs-muted)]">Loading rules…</p>
		{:else if rules.length === 0}
			<p
				class="fs-meta mt-4 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/30 px-4 py-3 text-[var(--fs-muted)]"
			>
				No edit rules yet. Create a regex cleanup or exact replacement rule below.
			</p>
		{:else}
			<ul
				class="mt-4 divide-y divide-[var(--fs-line)] rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/30"
			>
				{#each rules as rule (rule.id)}
					{@const ruleAction = pendingRuleActions[rule.id] ?? null}
					<li class="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center">
						<div class="min-w-0 space-y-1.5">
							<div class="flex flex-wrap items-center gap-2">
								{#if rule.kind === 'regex' && rule.regex_pattern}
									<code
										class="fs-meta max-w-full truncate rounded-md border border-[var(--fs-line)] bg-[#090c11] px-2 py-0.5 font-mono text-[var(--fs-accent)]"
									>
										{rule.regex_pattern}
									</code>
									{#each rule.regex_fields as field (field)}
										<span
											class="rounded-full border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] px-2 py-0.5 font-mono text-[0.75rem] text-[var(--fs-muted)]"
										>
											{field}
										</span>
									{/each}
								{:else}
									<span class="fs-body truncate font-medium text-[var(--fs-ink)]">
										{rule.match_artist} — {rule.match_track}
									</span>
									<span
										class="rounded-full border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] px-2 py-0.5 text-[0.75rem] text-[var(--fs-muted)] uppercase"
									>
										exact
									</span>
								{/if}
								{#if !rule.enabled}
									<span
										class="rounded-full border border-[var(--fs-line)] px-2 py-0.5 text-[0.75rem] text-[var(--fs-muted)]"
									>
										Disabled
									</span>
								{/if}
							</div>
							<p class="fs-meta truncate text-[var(--fs-muted)]">
								<span class="text-[var(--fs-ink)]/90">{rule.name}</span>
								·
								<span class="fs-tabular">
									{rule.match_count.toLocaleString()}
									{rule.match_count === 1 ? 'match' : 'matches'}
								</span>
							</p>
						</div>
						<div class="flex shrink-0 items-center gap-2">
							<ActionButton
								type="button"
								pending={ruleAction === 'toggle'}
								pendingLabel="Saving…"
								disabled={ruleAction !== null || applyingRules}
								onclick={() => void toggleRule(rule)}
								class="fs-btn-ghost min-h-9 text-sm"
							>
								{rule.enabled ? 'Disable' : 'Enable'}
							</ActionButton>
							<ActionButton
								type="button"
								pending={ruleAction === 'delete'}
								pendingLabel="Deleting…"
								disabled={ruleAction !== null || applyingRules}
								onclick={() => requestDeleteRule(rule)}
								class="fs-btn-danger-ghost min-h-9 px-3 text-sm"
							>
								Delete
							</ActionButton>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<!-- New rule form -->
	<section class="border-t border-[var(--fs-line)] pt-6">
		<div class="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
			<h2 class="fs-h2">New rule</h2>
			<div
				class="inline-flex self-start rounded-lg border border-[var(--fs-line)] bg-[#090c11] p-1"
				role="group"
				aria-label="Rule type"
			>
				<button
					type="button"
					aria-pressed={kind === 'regex'}
					onclick={() => {
						kind = 'regex';
					}}
					class="fs-meta cursor-pointer rounded-md px-3 py-1 font-medium transition-colors {kind ===
					'regex'
						? 'bg-[var(--fs-surface-raised)] text-[var(--fs-accent)]'
						: 'text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
				>
					Regex cleanup
				</button>
				<button
					type="button"
					aria-pressed={kind === 'exact'}
					onclick={() => {
						kind = 'exact';
					}}
					class="fs-meta cursor-pointer rounded-md px-3 py-1 font-medium transition-colors {kind ===
					'exact'
						? 'bg-[var(--fs-surface-raised)] text-[var(--fs-accent)]'
						: 'text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
				>
					Exact replace
				</button>
			</div>
		</div>

		<form
			class="mt-4 grid gap-4 sm:grid-cols-2"
			onsubmit={(event) => {
				event.preventDefault();
				void createRule();
			}}
		>
			<label class="fs-label sm:col-span-2">
				Name (optional)
				<input
					type="text"
					bind:value={name}
					maxlength="120"
					placeholder="Strip remaster suffixes"
					class="fs-input mt-1 w-full"
				/>
			</label>

			{#if kind === 'exact'}
				<label class="fs-label">
					Match artist
					<input type="text" bind:value={matchArtist} required class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-label">
					Match track
					<input type="text" bind:value={matchTrack} required class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-label sm:col-span-2">
					Match album (optional)
					<input type="text" bind:value={matchAlbum} class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-label">
					Replace artist
					<input type="text" bind:value={replaceArtist} class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-label">
					Replace album artist
					<input type="text" bind:value={replaceAlbumArtist} class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-label">
					Replace track
					<input type="text" bind:value={replaceTrack} class="fs-input mt-1 w-full" />
				</label>
				<label class="fs-label">
					Replace album
					<input type="text" bind:value={replaceAlbum} class="fs-input mt-1 w-full" />
				</label>
			{:else}
				<label class="fs-label sm:col-span-2">
					Regex pattern
					<input
						type="text"
						bind:value={regexPattern}
						required
						maxlength="200"
						placeholder="\s*-\s*(?:201\d|202\d)\s+Remaster$"
						class="fs-input mt-1 w-full font-mono"
					/>
				</label>

				<div class="flex flex-col justify-between gap-4 sm:col-span-2 sm:flex-row sm:items-start">
					<fieldset class="min-w-0">
						<legend class="fs-label">Target fields</legend>
						<div class="mt-2 flex flex-wrap gap-4">
							{#each REGEX_TARGET_FIELDS as field (field)}
								<label
									class="fs-meta inline-flex cursor-pointer items-center gap-2 text-[var(--fs-ink)]"
								>
									<input
										type="checkbox"
										checked={regexFields.includes(field)}
										onchange={() => toggleField(field)}
										class="accent-[var(--fs-accent)]"
									/>
									<span class="font-mono">{field}</span>
								</label>
							{/each}
						</div>
					</fieldset>

					<div class="sm:text-right">
						<label
							class="fs-body inline-flex cursor-pointer items-center gap-2 text-[var(--fs-ink)]"
						>
							<input type="checkbox" bind:checked={extractMode} class="accent-[var(--fs-accent)]" />
							<span>Extract named groups</span>
						</label>
						{#if extractMode}
							<p class="fs-meta mt-1 text-[var(--fs-muted)]" data-testid="named-groups-hint">
								Supported groups:
								<code class="font-mono text-[var(--fs-ink)]">
									{SUPPORTED_NAMED_GROUPS.join(', ')}
								</code>
							</p>
						{/if}
					</div>
				</div>

				<label class="fs-label">
					Replace artist with
					<input
						type="text"
						bind:value={replaceArtist}
						placeholder="Leave blank to strip match"
						class="fs-input mt-1 w-full"
					/>
				</label>
				<label class="fs-label">
					Replace album artist with
					<input
						type="text"
						bind:value={replaceAlbumArtist}
						placeholder="Leave blank to strip match"
						class="fs-input mt-1 w-full"
					/>
				</label>
				<label class="fs-label">
					Replace track with
					<input
						type="text"
						bind:value={replaceTrack}
						placeholder="Leave blank to strip match"
						class="fs-input mt-1 w-full"
					/>
				</label>
				<label class="fs-label">
					Replace album with
					<input
						type="text"
						bind:value={replaceAlbum}
						placeholder="Leave blank to strip match"
						class="fs-input mt-1 w-full"
					/>
				</label>
			{/if}

			<div class="flex justify-end sm:col-span-2">
				<ActionButton
					type="submit"
					pending={creatingRule}
					pendingLabel="Saving…"
					disabled={applyingRules}
					class="fs-btn-primary min-h-10"
				>
					Save rule
				</ActionButton>
			</div>
		</form>
	</section>

	<!-- Test & apply rules -->
	<section class="space-y-5 border-t border-[var(--fs-line)] pt-6">
		<div>
			<h2 class="fs-h2">Test &amp; apply rules</h2>
			<p class="fs-meta mt-1 text-[var(--fs-muted)]">
				Test saved rules against a sample track or preview retroactive changes against your recent
				listening history before committing.
			</p>
		</div>

		<form
			class="grid gap-3 sm:grid-cols-3"
			onsubmit={(event) => {
				event.preventDefault();
				void testRules();
			}}
		>
			<label class="fs-label">
				Sample artist
				<input type="text" bind:value={sampleArtist} class="fs-input mt-1 w-full" />
			</label>
			<label class="fs-label">
				Sample track
				<input type="text" bind:value={sampleTrack} class="fs-input mt-1 w-full" />
			</label>
			<label class="fs-label">
				Sample album
				<input type="text" bind:value={sampleAlbum} class="fs-input mt-1 w-full" />
			</label>
			<div class="sm:col-span-3">
				<ActionButton
					type="submit"
					pending={testingRules}
					pendingLabel="Testing…"
					class="fs-btn-ghost min-h-10"
				>
					Run sample test
				</ActionButton>
			</div>
		</form>

		{#if testResult}
			<div class="rounded-xl border border-[var(--fs-line)] bg-[#090c11]/80 p-3.5">
				<p class="fs-meta text-[var(--fs-muted)]">
					{testResult.matched ? 'Rules matched.' : 'No rules matched.'}
				</p>
				<p class="fs-meta mt-1.5 font-mono text-[var(--fs-muted)]">
					{formatSampleLine(testResult.before)}
				</p>
				<p class="fs-meta mt-1 font-mono text-[var(--fs-accent)]">
					<span aria-hidden="true">→</span>
					{formatSampleLine(testResult.after)}
				</p>
			</div>
		{/if}

		<!-- Retroactive dry-run preview & apply -->
		<div class="space-y-4 border-t border-[var(--fs-line)]/70 pt-5">
			{#if applyPreview}
				<div
					class="overflow-hidden rounded-xl border border-[var(--fs-line)] bg-[#090c11]/80"
					data-testid="dry-run-preview"
				>
					<div
						class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/40 px-4 py-2.5"
					>
						<span class="fs-meta font-medium text-[var(--fs-muted)]">Dry-run preview</span>
						<span class="fs-meta fs-tabular font-mono text-[var(--fs-accent)]">
							Scanned {applyPreview.scanned.toLocaleString()} · Matched
							{applyPreview.matched.toLocaleString()}
						</span>
					</div>

					{#if applyPreview.matched === 0}
						<p class="fs-meta px-4 py-3 text-[var(--fs-muted)]">
							No recent scrobbles matched your active rules.
						</p>
					{:else}
						<ul class="divide-y divide-[var(--fs-line)]/70">
							{#each applyPreview.samples as sample (sample.id)}
								<li
									class="fs-meta flex flex-col gap-1.5 px-4 py-3 font-mono sm:flex-row sm:items-center sm:gap-2"
								>
									<span class="truncate text-[var(--fs-muted)] line-through">
										{formatSampleLine(sample.before)}
									</span>
									<span class="shrink-0 text-[var(--fs-accent)]" aria-hidden="true">→</span>
									<span class="truncate text-[var(--fs-ink)]">
										{formatSampleLine(sample.after)}
									</span>
								</li>
							{/each}
						</ul>
						{#if applyPreview.matched > applyPreview.samples.length}
							<p
								class="fs-meta border-t border-[var(--fs-line)]/70 px-4 py-2 text-[var(--fs-muted)]"
							>
								Showing first {applyPreview.samples.length.toLocaleString()} of
								{applyPreview.matched.toLocaleString()} matched scrobbles.
							</p>
						{/if}
					{/if}
				</div>
			{/if}

			<div class="flex flex-wrap items-center justify-between gap-3">
				<span class="fs-meta text-[var(--fs-muted)]">
					Scans up to 2,000 recent scrobbles. Preview matches before applying changes.
				</span>
				<div class="flex flex-wrap items-center gap-3">
					<ActionButton
						type="button"
						pending={previewingApply}
						pendingLabel="Previewing…"
						disabled={applyingRules}
						onclick={() => void previewApplyRules()}
						class="fs-btn-ghost min-h-10"
					>
						Preview matches
					</ActionButton>
					<ActionButton
						type="button"
						pending={applyingRules}
						pendingLabel="Applying…"
						disabled={!canApplyPreview}
						onclick={requestApplyConfirmation}
						class="fs-btn-primary min-h-10"
					>
						{#if applyPreview && applyPreview.matched > 0}
							Apply {applyPreview.matched.toLocaleString()}
							{applyPreview.matched === 1 ? 'change' : 'changes'}
						{:else}
							Apply changes
						{/if}
					</ActionButton>
				</div>
			</div>
		</div>
	</section>

	<ConfirmDialog
		open={confirmAction !== null}
		title={confirmAction?.title ?? ''}
		body={confirmAction?.body ?? ''}
		confirmLabel={confirmAction?.confirmLabel ?? 'Confirm'}
		confirmClass={confirmAction?.confirmClass}
		titleId="edit-rules-confirm-dialog-title"
		oncancel={closeConfirm}
		onconfirm={runConfirmedAction}
	/>
</div>
