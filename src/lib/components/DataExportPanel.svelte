<script lang="ts">
	import { beforeNavigate } from '$app/navigation';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';

	interface Props {
		totalScrobbles: number;
	}

	let { totalScrobbles }: Props = $props();

	const DEFAULT_LB_SERVER = 'https://api.listenbrainz.org';
	const BATCH_SIZE = 250;

	let lbServerUrl = $state(DEFAULT_LB_SERVER);
	let lbToken = $state('');
	let showToken = $state(false);
	let includeFollowersOnly = $state(false);

	let serverError = $state<string | null>(null);
	let tokenError = $state<string | null>(null);

	let serverInputEl = $state<HTMLInputElement | null>(null);
	let tokenInputEl = $state<HTMLInputElement | null>(null);

	type PushState = 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
	let pushState = $state<PushState>('idle');
	let pushedCount = $state(0);
	let pushTotal = $state(0);
	let targetUser = $state<string | null>(null);
	let backoffNotice = $state<string | null>(null);
	let statusMessage = $state<{ text: string; isError: boolean } | null>(null);

	let cancelRequested = false;
	let activeAbortController: AbortController | null = null;

	const isPushing = $derived(pushState === 'running');
	const progressPercent = $derived.by(() => {
		if (pushTotal <= 0) return pushState === 'completed' ? 100 : 0;
		return Math.min(100, Math.round((pushedCount / pushTotal) * 100));
	});

	$effect(() => {
		if (!isPushing) return;
		const handleBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = '';
		};
		window.addEventListener('beforeunload', handleBeforeUnload);
		return () => {
			window.removeEventListener('beforeunload', handleBeforeUnload);
		};
	});

	beforeNavigate(({ cancel }) => {
		if (!isPushing) return;
		if (
			typeof window !== 'undefined' &&
			!window.confirm('A ListenBrainz export is still running. Leave this page and stop it?')
		) {
			cancel();
		} else {
			cancelRequested = true;
			activeAbortController?.abort();
		}
	});

	function validateServerUrlInput(value: string): string | null {
		const trimmed = value.trim();
		if (!trimmed) return null;
		try {
			const parsed = new URL(trimmed);
			if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
				return 'Server URL must start with https:// or http://.';
			}
			if (parsed.search || parsed.hash) {
				return 'Server URL should not include a query string or fragment.';
			}
			return null;
		} catch {
			return 'Enter a valid server URL, such as https://api.listenbrainz.org.';
		}
	}

	async function sleepCancellable(ms: number, signal: AbortSignal): Promise<void> {
		if (ms <= 0 || signal.aborted) return;
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				signal.removeEventListener('abort', onAbort);
				resolve();
			}, ms);
			const onAbort = () => {
				clearTimeout(timer);
				resolve();
			};
			signal.addEventListener('abort', onAbort, { once: true });
		});
	}

	function cancelPush() {
		cancelRequested = true;
		activeAbortController?.abort();
		pushState = 'cancelled';
		backoffNotice = null;
		const message =
			pushedCount > 0
				? `Export stopped after pushing ${pushedCount.toLocaleString()} plays.`
				: 'ListenBrainz export cancelled.';
		statusMessage = { text: message, isError: false };
	}

	async function handleListenBrainzPush(event: SubmitEvent) {
		event.preventDefault();
		if (isPushing) return;

		serverError = validateServerUrlInput(lbServerUrl);
		tokenError = lbToken.trim() ? null : 'Enter your ListenBrainz user token to push listens.';

		if (serverError) {
			serverInputEl?.focus();
			return;
		}
		if (tokenError) {
			tokenInputEl?.focus();
			return;
		}

		cancelRequested = false;
		pushState = 'running';
		pushedCount = 0;
		pushTotal = 0;
		targetUser = null;
		backoffNotice = null;
		statusMessage = null;

		const controller = new AbortController();
		activeAbortController = controller;

		const resolvedServer = lbServerUrl.trim() || DEFAULT_LB_SERVER;
		const tokenValue = lbToken.trim();
		let offset = 0;
		let rateLimitRetries = 0;

		try {
			while (!cancelRequested) {
				const res = await fetch('/api/export/listenbrainz', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						serverUrl: resolvedServer,
						token: tokenValue,
						includeFollowersOnly,
						offset,
						batchSize: BATCH_SIZE
					}),
					signal: controller.signal
				});

				if (res.status === 429) {
					rateLimitRetries += 1;
					if (rateLimitRetries > 5) {
						throw new Error('ListenBrainz rate limit persisted. Wait a minute and try again.');
					}
					const body = (await res.json().catch(() => ({}))) as { retryAfterSeconds?: number };
					const retrySeconds = Math.max(1, Math.min(60, Number(body.retryAfterSeconds ?? 5)));
					backoffNotice = `ListenBrainz asked us to slow down. Resuming in ${retrySeconds}s…`;
					await sleepCancellable(retrySeconds * 1000, controller.signal);
					backoffNotice = null;
					continue;
				}

				const body = (await res.json().catch(() => ({}))) as {
					error?: string;
					submitted?: number;
					total?: number;
					nextOffset?: number;
					hasMore?: boolean;
					targetUser?: string | null;
					rateLimitRemaining?: number | null;
					rateLimitResetIn?: number | null;
				};

				if (!res.ok) {
					throw new Error(body.error || `Export failed with HTTP ${res.status}`);
				}

				rateLimitRetries = 0;
				if (body.targetUser) {
					targetUser = body.targetUser;
				}
				pushTotal = Number(body.total ?? 0);
				pushedCount += Number(body.submitted ?? 0);
				offset = Number(body.nextOffset ?? offset);

				if (!body.hasMore) {
					pushState = 'completed';
					const destLabel = targetUser ? `ListenBrainz (${targetUser})` : 'ListenBrainz';
					const doneMsg =
						pushTotal === 0
							? 'No matching scrobbles to export.'
							: `Pushed ${pushedCount.toLocaleString()} plays to ${destLabel}. Duplicate timestamps are safely deduplicated by ListenBrainz.`;
					statusMessage = { text: doneMsg, isError: false };
					lbToken = '';
					showToken = false;
					break;
				}

				// Respect ListenBrainz rate-limit headers proactively between batches
				if (
					body.rateLimitRemaining !== null &&
					body.rateLimitRemaining !== undefined &&
					body.rateLimitRemaining <= 1 &&
					body.rateLimitResetIn
				) {
					const pauseSec = Math.max(1, Math.min(30, body.rateLimitResetIn));
					backoffNotice = `Waiting ${pauseSec}s for ListenBrainz rate-limit window…`;
					await sleepCancellable(pauseSec * 1000, controller.signal);
					backoffNotice = null;
				}
			}
		} catch (err) {
			if (cancelRequested || (err instanceof DOMException && err.name === 'AbortError')) {
				return;
			}
			pushState = 'error';
			const message =
				err instanceof Error ? err.message : 'Failed to push listens to ListenBrainz.';
			statusMessage = { text: message, isError: true };
		} finally {
			activeAbortController = null;
			backoffNotice = null;
		}
	}
</script>

<div class="min-w-0 space-y-6">
	<div>
		<h2 class="fs-h2">Export &amp; data portability</h2>
		<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
			Your listening history belongs to you — zero lock-in. Download platform-agnostic archives
			anytime or send your {totalScrobbles.toLocaleString()} scrobbles straight to another service.
		</p>
	</div>

	<!-- 1. Platform-agnostic archives -->
	<section
		aria-labelledby="export-agnostic-heading"
		class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/45 p-4"
	>
		<div class="flex flex-wrap items-baseline justify-between gap-2">
			<h3 id="export-agnostic-heading" class="fs-body font-semibold text-[var(--fs-ink)]">
				Platform-agnostic archives
			</h3>
			<span class="fs-meta text-[var(--fs-muted)]">Open formats · Self-describing</span>
		</div>
		<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
			Full-fidelity exports that work anywhere — spreadsheets, scripts, backups, or moving to
			another Fediverse server.
		</p>

		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<div class="mt-4 space-y-3">
			<div class="rounded-lg border border-[var(--fs-accent)]/35 bg-[var(--fs-accent)]/5 p-3.5">
				<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<div class="min-w-0">
						<p class="fs-body font-semibold text-[var(--fs-ink)]">
							Complete account takeout (JSON)
						</p>
						<p class="fs-meta mt-0.5 [text-wrap:pretty] text-[var(--fs-muted)]">
							Includes all scrobbles (with MusicBrainz IDs &amp; ISRC), loved tracks, tags,
							rotation, obsessions, edit rules, and followed accounts. Can be re-imported into any
							FediScrobble instance.
						</p>
					</div>
					<a
						href="/api/export?format=takeout"
						class="fs-btn-primary min-h-10 shrink-0 justify-center text-center"
					>
						Download takeout JSON
					</a>
				</div>
			</div>

			<div class="grid gap-2.5 sm:grid-cols-3">
				<a
					href="/api/export?format=csv"
					class="fs-btn-ghost min-h-11 flex-col items-start justify-center gap-0.5 px-3.5 py-2.5 text-left"
				>
					<span class="font-medium text-[var(--fs-ink)]">Universal CSV</span>
					<span class="text-xs font-normal text-[var(--fs-muted)]">Spreadsheets &amp; MBIDs</span>
				</a>
				<a
					href="/api/export?format=jsonl"
					class="fs-btn-ghost min-h-11 flex-col items-start justify-center gap-0.5 px-3.5 py-2.5 text-left"
				>
					<span class="font-medium text-[var(--fs-ink)]">JSONL / NDJSON</span>
					<span class="text-xs font-normal text-[var(--fs-muted)]">One play per line</span>
				</a>
				<a
					href="/api/export?format=activitystreams"
					class="fs-btn-ghost min-h-11 flex-col items-start justify-center gap-0.5 px-3.5 py-2.5 text-left"
				>
					<span class="font-medium text-[var(--fs-ink)]">ActivityStreams 2.0</span>
					<span class="text-xs font-normal text-[var(--fs-muted)]">Open Fediverse JSON-LD</span>
				</a>
			</div>
		</div>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</section>

	<!-- 2. ListenBrainz export -->
	<section
		aria-labelledby="export-listenbrainz-heading"
		class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/45 p-4"
	>
		<div class="flex flex-wrap items-baseline justify-between gap-2">
			<h3 id="export-listenbrainz-heading" class="fs-body font-semibold text-[var(--fs-ink)]">
				Export to ListenBrainz
			</h3>
			<span class="fs-meta text-[var(--fs-muted)]">No 14-day limit</span>
		</div>
		<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
			Download a ListenBrainz-formatted archive or push your full history directly to
			<a href="https://listenbrainz.org" target="_blank" rel="noopener noreferrer" class="fs-link">
				ListenBrainz
			</a>
			or any ListenBrainz-compatible server.
		</p>

		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<div class="mt-3.5 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
			<a href="/api/export?format=listenbrainz" class="fs-btn-ghost min-h-10 w-full sm:w-auto">
				Download ListenBrainz JSON
			</a>
			<a href="/api/export?format=jsonl" class="fs-btn-ghost min-h-10 w-full sm:w-auto">
				Download ListenBrainz JSONL
			</a>
		</div>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->

		<form
			action="/api/export/listenbrainz"
			method="POST"
			aria-labelledby="lb-direct-export-heading"
			novalidate
			onsubmit={handleListenBrainzPush}
			class="mt-4 space-y-3.5 border-t border-[var(--fs-line)] pt-4"
		>
			<h4 id="lb-direct-export-heading" class="fs-meta font-semibold text-[var(--fs-ink)]">
				Push directly via ListenBrainz API
			</h4>

			<FormField
				id="lb-export-server"
				label="ListenBrainz server URL"
				hint="Defaults to https://api.listenbrainz.org. Works with compatible self-hosted servers too."
				error={serverError}
			>
				{#snippet children({ describedby, invalid })}
					<input
						id="lb-export-server"
						bind:this={serverInputEl}
						name="serverUrl"
						type="url"
						bind:value={lbServerUrl}
						disabled={isPushing}
						autocomplete="url"
						autocorrect="off"
						autocapitalize="none"
						spellcheck={false}
						enterkeyhint="next"
						aria-describedby={describedby}
						aria-invalid={invalid}
						onblur={() => {
							serverError = validateServerUrlInput(lbServerUrl);
						}}
						oninput={() => {
							if (serverError) serverError = null;
						}}
						placeholder="https://api.listenbrainz.org"
						class="fs-input w-full"
					/>
				{/snippet}
			</FormField>

			<FormField
				id="lb-export-token"
				label="ListenBrainz user token"
				hint="Find this in your ListenBrainz profile settings. Used once for this export and never stored on FediScrobble."
				error={tokenError}
			>
				{#snippet children({ describedby, invalid })}
					<div class="flex gap-2">
						<input
							id="lb-export-token"
							bind:this={tokenInputEl}
							name="token"
							type={showToken ? 'text' : 'password'}
							bind:value={lbToken}
							disabled={isPushing}
							required
							autocomplete="off"
							autocorrect="off"
							autocapitalize="none"
							spellcheck={false}
							enterkeyhint="done"
							aria-describedby={describedby}
							aria-invalid={invalid}
							oninput={() => {
								if (tokenError && lbToken.trim()) tokenError = null;
							}}
							placeholder="Paste ListenBrainz user token"
							class="fs-input min-w-0 flex-1"
						/>
						<button
							type="button"
							aria-pressed={showToken}
							disabled={isPushing}
							onclick={() => {
								showToken = !showToken;
							}}
							class="fs-btn-ghost min-h-10 shrink-0 px-3"
						>
							{showToken ? 'Hide' : 'Show'}
						</button>
					</div>
				{/snippet}
			</FormField>

			<div class="flex items-start gap-2.5">
				<input
					id="lb-export-include-followers"
					name="includeFollowersOnly"
					type="checkbox"
					bind:checked={includeFollowersOnly}
					disabled={isPushing}
					class="mt-0.5 h-4 w-4 shrink-0 rounded border-[var(--fs-line)] accent-[var(--fs-accent)]"
				/>
				<label
					for="lb-export-include-followers"
					class="fs-meta cursor-pointer text-[var(--fs-muted)]"
				>
					Include followers-only plays (ListenBrainz listening history is public)
				</label>
			</div>

			{#if isPushing || pushTotal > 0}
				<div class="space-y-1.5 rounded-lg border border-[var(--fs-line)] bg-[#090c11]/60 p-3">
					<div class="flex items-center justify-between gap-2 text-xs text-[var(--fs-muted)]">
						<span>
							{#if isPushing}
								Pushing{targetUser ? ` to ${targetUser}` : ''}…
							{:else if pushState === 'completed'}
								Export complete
							{:else if pushState === 'cancelled'}
								Export stopped
							{:else}
								Export status
							{/if}
						</span>
						<span class="font-mono text-[var(--fs-ink)]">
							{pushedCount.toLocaleString()} / {pushTotal.toLocaleString()} ({progressPercent}%)
						</span>
					</div>
					<progress
						max={Math.max(1, pushTotal)}
						value={pushedCount}
						class="h-2 w-full overflow-hidden rounded-full accent-[var(--fs-accent)]"
					></progress>
					{#if backoffNotice}
						<p class="fs-meta text-[var(--fs-muted)]" role="status">{backoffNotice}</p>
					{/if}
				</div>
			{/if}

			{#if statusMessage}
				<StatusBanner
					message={statusMessage.text}
					tone={statusMessage.isError ? 'error' : 'success'}
					variant="box"
				/>
			{/if}

			<div class="flex flex-wrap items-center gap-2.5">
				<ActionButton
					type="submit"
					pending={isPushing}
					pendingLabel="Pushing to ListenBrainz…"
					class="fs-btn-primary min-h-10"
				>
					Push history to ListenBrainz
				</ActionButton>
				{#if isPushing}
					<button type="button" onclick={cancelPush} class="fs-btn-ghost min-h-10"> Cancel </button>
				{/if}
			</div>
		</form>
	</section>

	<!-- 3. Last.fm export -->
	<section
		aria-labelledby="export-lastfm-heading"
		class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/45 p-4"
	>
		<div class="flex flex-wrap items-baseline justify-between gap-2">
			<h3 id="export-lastfm-heading" class="fs-body font-semibold text-[var(--fs-ink)]">
				Export to Last.fm
			</h3>
			<span class="fs-meta text-[var(--fs-muted)]">CSV for Last.fm importers</span>
		</div>
		<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
			Download a Last.fm-formatted CSV (<code class="font-mono text-xs text-[var(--fs-ink)]">
				artist, album, track, timestamp, album_artist, duration
			</code>) ready for
			<a href="https://openscrobbler.com" target="_blank" rel="noopener noreferrer" class="fs-link">
				Open Scrobbler
			</a>,
			<a
				href="https://github.com/SHOEGAZEssb/Last.fm-Scrubbler-WPF"
				target="_blank"
				rel="noopener noreferrer"
				class="fs-link"
			>
				Last.fm Scrubbler
			</a>, or Finale.
		</p>

		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<div class="mt-3.5">
			<a href="/api/export?format=lastfm-csv" class="fs-btn-ghost min-h-10 w-full sm:w-auto">
				Download Last.fm CSV
			</a>
		</div>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->

		<p class="fs-meta mt-3 [text-wrap:pretty] text-[var(--fs-muted)]">
			Note: Last.fm&apos;s scrobble API rejects timestamps older than 14 days, so CSV import via
			Open Scrobbler or Last.fm Scrubbler is the best way to bring older listening history over.
		</p>
	</section>
</div>
