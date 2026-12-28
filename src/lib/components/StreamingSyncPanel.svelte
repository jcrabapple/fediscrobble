<script lang="ts">
	import { invalidateAll, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';
	import type { StreamingMirrorDto, StreamingProvider } from '#lib/server/streaming';

	interface Props {
		mirrors: StreamingMirrorDto[];
		config: {
			spotifyConfigured: boolean;
			hasServerLastFmApiKey: boolean;
		};
		onConfirmDisconnect: (opts: {
			title: string;
			body: string;
			confirmLabel: string;
			onConfirm: () => Promise<void>;
		}) => void;
	}

	let { mirrors, config, onConfirmDisconnect }: Props = $props();

	let spotifyMirror = $derived(mirrors.find((m) => m.provider === 'spotify') ?? null);
	let lastfmMirror = $derived(mirrors.find((m) => m.provider === 'lastfm') ?? null);
	let listenbrainzMirror = $derived(mirrors.find((m) => m.provider === 'listenbrainz') ?? null);

	// Form inputs
	let lastfmUsername = $state('');
	let lastfmApiKey = $state('');
	let lbUsername = $state('');
	let lbToken = $state('');

	// Per-provider pending action and status banners
	let pendingAction = $state<
		Record<StreamingProvider, 'save' | 'sync' | 'toggle' | 'disconnect' | null>
	>({
		spotify: null,
		lastfm: null,
		listenbrainz: null
	});
	let statusByProvider = $state<
		Record<StreamingProvider, { text: string; isError: boolean } | null>
	>({
		spotify: null,
		lastfm: null,
		listenbrainz: null
	});

	// Surface Spotify OAuth callback flash params once
	let handledSpotifyQuery = $state<string | null>(null);
	$effect(() => {
		const spotifyState = page.url.searchParams.get('spotify');
		const spotifyError = page.url.searchParams.get('spotify_error');
		const key = `${spotifyState ?? ''}|${spotifyError ?? ''}`;
		if (key === '|' || handledSpotifyQuery === key) return;
		handledSpotifyQuery = key;

		if (spotifyState === 'connected') {
			statusByProvider.spotify = {
				text: 'Spotify connected. New plays and now-playing updates will sync automatically every 60 seconds.',
				isError: false
			};
		} else if (spotifyError) {
			statusByProvider.spotify = {
				text: spotifyError,
				isError: true
			};
		}

		const cleaned = new URL(page.url.href);
		cleaned.searchParams.delete('spotify');
		cleaned.searchParams.delete('spotify_error');
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void replaceState(cleaned, page.state);
	});

	function formatRelativeSync(iso: string | null): string {
		if (!iso) return 'Not synced yet';
		const ms = Date.parse(iso);
		if (!Number.isFinite(ms)) return 'Not synced yet';
		const deltaSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
		if (deltaSec < 60) return `Last synced ${deltaSec}s ago`;
		const deltaMin = Math.floor(deltaSec / 60);
		if (deltaMin < 60) return `Last synced ${deltaMin}m ago`;
		const deltaHr = Math.floor(deltaMin / 60);
		if (deltaHr < 24) return `Last synced ${deltaHr}h ago`;
		const deltaDays = Math.floor(deltaHr / 24);
		return `Last synced ${deltaDays}d ago`;
	}

	async function parseJsonSafe<T>(res: Response): Promise<Partial<T> & { message?: string }> {
		try {
			return (await res.json()) as Partial<T> & { message?: string };
		} catch {
			return {};
		}
	}

	async function toggleAutoSync(provider: StreamingProvider, nextEnabled: boolean) {
		if (pendingAction[provider] !== null) return;
		pendingAction[provider] = 'toggle';
		statusByProvider[provider] = null;
		try {
			const res = await fetch('/api/mirrors/streaming', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ provider, enabled: nextEnabled })
			});
			const body = await parseJsonSafe(res);
			if (!res.ok) {
				statusByProvider[provider] = {
					text: body.message || `Could not update auto-sync (${res.status})`,
					isError: true
				};
				return;
			}
			await invalidateAll();
		} catch (err) {
			statusByProvider[provider] = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			pendingAction[provider] = null;
		}
	}

	async function syncProviderNow(provider: StreamingProvider) {
		if (pendingAction[provider] !== null) return;
		pendingAction[provider] = 'sync';
		statusByProvider[provider] = null;
		try {
			const res = await fetch('/api/mirrors/streaming/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ provider })
			});
			const body = await parseJsonSafe<{
				result?: {
					imported: number;
					duplicates: number;
					nowPlayingUpdated: boolean;
				};
			}>(res);
			if (!res.ok) {
				statusByProvider[provider] = {
					text: body.message || `Sync failed (${res.status})`,
					isError: true
				};
				await invalidateAll();
				return;
			}
			const r = body.result;
			const parts: string[] = [];
			if (r) {
				parts.push(r.imported === 1 ? 'Imported 1 new play' : `Imported ${r.imported} new plays`);
				if (r.duplicates > 0) {
					parts.push(`${r.duplicates} already recorded`);
				}
				if (r.nowPlayingUpdated) {
					parts.push('now playing updated');
				}
			}
			statusByProvider[provider] = {
				text: parts.length > 0 ? `${parts.join(' · ')}.` : 'Sync complete.',
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			statusByProvider[provider] = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			pendingAction[provider] = null;
		}
	}

	async function saveAndSyncHub(
		e: SubmitEvent,
		provider: 'lastfm' | 'listenbrainz'
	): Promise<void> {
		e.preventDefault();
		if (pendingAction[provider] !== null) return;
		pendingAction[provider] = 'save';
		statusByProvider[provider] = null;

		const payload =
			provider === 'lastfm'
				? {
						provider,
						username: lastfmUsername.trim(),
						apiKey: lastfmApiKey.trim() || undefined,
						enabled: true
					}
				: {
						provider,
						username: lbUsername.trim(),
						userToken: lbToken.trim() || undefined,
						enabled: true
					};

		try {
			const saveRes = await fetch('/api/mirrors/streaming', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const saveBody = await parseJsonSafe(saveRes);
			if (!saveRes.ok) {
				statusByProvider[provider] = {
					text: saveBody.message || `Could not save connection (${saveRes.status})`,
					isError: true
				};
				return;
			}

			if (provider === 'lastfm') {
				lastfmApiKey = '';
			} else {
				lbToken = '';
			}

			const syncRes = await fetch('/api/mirrors/streaming/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ provider })
			});
			const syncBody = await parseJsonSafe<{
				result?: {
					imported: number;
					duplicates: number;
					nowPlayingUpdated: boolean;
				};
			}>(syncRes);

			if (!syncRes.ok) {
				statusByProvider[provider] = {
					text: syncBody.message || `Saved, but initial sync failed (${syncRes.status})`,
					isError: true
				};
			} else {
				const r = syncBody.result;
				statusByProvider[provider] = {
					text: r
						? `Connected and synced (${r.imported} new ${r.imported === 1 ? 'play' : 'plays'}).`
						: 'Connected and synced.',
					isError: false
				};
			}
			await invalidateAll();
		} catch (err) {
			statusByProvider[provider] = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			pendingAction[provider] = null;
		}
	}

	function confirmDisconnect(provider: StreamingProvider, label: string) {
		onConfirmDisconnect({
			title: `Disconnect ${label}?`,
			body: `FediScrobble will stop polling ${label} and immediately delete its stored credentials. Previously recorded scrobbles stay in your history.`,
			confirmLabel: `Disconnect ${label}`,
			onConfirm: async () => {
				if (pendingAction[provider] !== null) return;
				pendingAction[provider] = 'disconnect';
				statusByProvider[provider] = null;
				try {
					const res = await fetch(
						`/api/mirrors/streaming?provider=${encodeURIComponent(provider)}`,
						{
							method: 'DELETE'
						}
					);
					const body = await parseJsonSafe(res);
					if (!res.ok) {
						statusByProvider[provider] = {
							text: body.message || `Could not disconnect ${label} (${res.status})`,
							isError: true
						};
						return;
					}
					statusByProvider[provider] = {
						text: `${label} disconnected and credentials removed.`,
						isError: false
					};
					await invalidateAll();
				} catch (err) {
					statusByProvider[provider] = {
						text: err instanceof Error ? err.message : 'Network error',
						isError: true
					};
				} finally {
					pendingAction[provider] = null;
				}
			}
		});
	}
</script>

<div class="space-y-6">
	<div>
		<h2 class="fs-h2">Continuous streaming sync</h2>
		<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
			Automatically poll your connected services every 60 seconds and update your now-playing
			status.
		</p>
	</div>

	<div
		class="divide-y divide-[var(--fs-line)] rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/45"
	>
		<!-- 1. Spotify Row -->
		<div class="space-y-3 p-5">
			<div class="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
				<div class="min-w-0">
					<h3 class="text-[1rem] font-medium text-[var(--fs-ink)]">Spotify</h3>
					{#if spotifyMirror}
						<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
							Connected as <span class="text-[var(--fs-ink)]">{spotifyMirror.handle}</span> ·
							{formatRelativeSync(spotifyMirror.lastSyncAt)}
						</p>
					{:else if config.spotifyConfigured}
						<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
							Automatically scrobble recent plays and currently playing tracks from Spotify.
						</p>
					{:else}
						<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
							Spotify sync is not configured by this server’s operator.
						</p>
					{/if}
				</div>

				<div class="flex flex-wrap items-center gap-3">
					{#if spotifyMirror}
						<div class="mr-1 inline-flex items-center gap-2.5">
							<span class="fs-meta text-[var(--fs-muted)]" id="auto-sync-label-spotify">
								Auto-sync
							</span>
							<button
								type="button"
								role="switch"
								aria-checked={spotifyMirror.enabled}
								aria-labelledby="auto-sync-label-spotify"
								disabled={pendingAction.spotify !== null}
								onclick={() => toggleAutoSync('spotify', !spotifyMirror.enabled)}
								class="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fs-accent)] disabled:opacity-55 {spotifyMirror.enabled
									? 'bg-[var(--fs-accent)]'
									: 'bg-[var(--fs-line)]'}"
							>
								<span
									class="inline-block h-4 w-4 rounded-full transition-transform duration-150 {spotifyMirror.enabled
										? 'translate-x-6 bg-[var(--fs-accent-ink)]'
										: 'translate-x-1 bg-[var(--fs-muted)]'}"
								></span>
							</button>
						</div>

						{#if spotifyMirror.needsReconnect && config.spotifyConfigured}
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
							<a href="/api/mirrors/spotify/auth" class="fs-btn-primary min-h-10 text-[0.875rem]">
								Reconnect Spotify
							</a>
						{/if}

						<ActionButton
							type="button"
							pending={pendingAction.spotify === 'sync'}
							pendingLabel="Syncing…"
							disabled={pendingAction.spotify !== null}
							onclick={() => syncProviderNow('spotify')}
							class="fs-btn-ghost min-h-10 text-[0.875rem]"
						>
							Sync now
						</ActionButton>
						<ActionButton
							type="button"
							pending={pendingAction.spotify === 'disconnect'}
							pendingLabel="Disconnecting…"
							disabled={pendingAction.spotify !== null}
							onclick={() => confirmDisconnect('spotify', 'Spotify')}
							class="fs-btn-danger-ghost min-h-10 px-3 text-[0.875rem]"
						>
							Disconnect
						</ActionButton>
					{:else if config.spotifyConfigured}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
						<a href="/api/mirrors/spotify/auth" class="fs-btn-primary min-h-10 text-[0.875rem]">
							Connect Spotify
						</a>
					{/if}
				</div>
			</div>

			{#if spotifyMirror?.lastError}
				<p role="alert" class="fs-meta text-[var(--fs-danger)]">
					{spotifyMirror.lastError}
				</p>
			{/if}
			<StatusBanner
				id="streaming-status-spotify"
				message={statusByProvider.spotify?.text}
				tone={statusByProvider.spotify?.isError ? 'error' : 'success'}
			/>
		</div>

		<!-- 2. Last.fm Row -->
		<div class="space-y-4 p-5">
			<div class="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
				<div class="min-w-0">
					<h3 class="text-[1rem] font-medium text-[var(--fs-ink)]">Last.fm</h3>
					{#if lastfmMirror}
						<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
							Pull inbound plays for user <span class="text-[var(--fs-ink)]">
								{lastfmMirror.handle}
							</span>
							· {formatRelativeSync(lastfmMirror.lastSyncAt)}
						</p>
					{:else}
						<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
							Poll recent tracks and now-playing updates from your Last.fm profile.
						</p>
					{/if}
				</div>

				{#if lastfmMirror}
					<div class="flex flex-wrap items-center gap-3">
						<div class="mr-1 inline-flex items-center gap-2.5">
							<span class="fs-meta text-[var(--fs-muted)]" id="auto-sync-label-lastfm">
								Auto-sync
							</span>
							<button
								type="button"
								role="switch"
								aria-checked={lastfmMirror.enabled}
								aria-labelledby="auto-sync-label-lastfm"
								disabled={pendingAction.lastfm !== null}
								onclick={() => toggleAutoSync('lastfm', !lastfmMirror.enabled)}
								class="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fs-accent)] disabled:opacity-55 {lastfmMirror.enabled
									? 'bg-[var(--fs-accent)]'
									: 'bg-[var(--fs-line)]'}"
							>
								<span
									class="inline-block h-4 w-4 rounded-full transition-transform duration-150 {lastfmMirror.enabled
										? 'translate-x-6 bg-[var(--fs-accent-ink)]'
										: 'translate-x-1 bg-[var(--fs-muted)]'}"
								></span>
							</button>
						</div>

						<ActionButton
							type="button"
							pending={pendingAction.lastfm === 'sync'}
							pendingLabel="Syncing…"
							disabled={pendingAction.lastfm !== null}
							onclick={() => syncProviderNow('lastfm')}
							class="fs-btn-ghost min-h-10 text-[0.875rem]"
						>
							Sync now
						</ActionButton>
						<ActionButton
							type="button"
							pending={pendingAction.lastfm === 'disconnect'}
							pendingLabel="Disconnecting…"
							disabled={pendingAction.lastfm !== null}
							onclick={() => confirmDisconnect('lastfm', 'Last.fm')}
							class="fs-btn-danger-ghost min-h-10 px-3 text-[0.875rem]"
						>
							Disconnect
						</ActionButton>
					</div>
				{/if}
			</div>

			{#if !lastfmMirror}
				<form
					onsubmit={(e) => saveAndSyncHub(e, 'lastfm')}
					class="flex flex-col gap-3.5 md:flex-row md:items-end"
				>
					<div class="min-w-0 flex-1 space-y-1.5">
						<label class="fs-label" for="streaming-lastfm-username">Last.fm username</label>
						<input
							id="streaming-lastfm-username"
							type="text"
							bind:value={lastfmUsername}
							required
							placeholder="alice_fm"
							class="fs-input w-full"
						/>
					</div>
					<div class="min-w-0 flex-1 space-y-1.5">
						<label class="fs-label" for="streaming-lastfm-apikey">
							{config.hasServerLastFmApiKey ? 'API key (optional)' : 'Last.fm API key'}
						</label>
						<input
							id="streaming-lastfm-apikey"
							type="password"
							bind:value={lastfmApiKey}
							required={!config.hasServerLastFmApiKey}
							placeholder={config.hasServerLastFmApiKey
								? 'Uses server key if blank'
								: '••••••••••••'}
							class="fs-input w-full"
						/>
					</div>
					<div class="shrink-0">
						<ActionButton
							type="submit"
							pending={pendingAction.lastfm === 'save'}
							pendingLabel="Saving…"
							disabled={pendingAction.lastfm !== null}
							class="fs-btn-primary min-h-10 w-full text-[0.875rem] whitespace-nowrap md:w-auto"
						>
							Save &amp; sync
						</ActionButton>
					</div>
				</form>
			{/if}

			{#if lastfmMirror?.lastError}
				<p role="alert" class="fs-meta text-[var(--fs-danger)]">
					{lastfmMirror.lastError}
				</p>
			{/if}
			<StatusBanner
				id="streaming-status-lastfm"
				message={statusByProvider.lastfm?.text}
				tone={statusByProvider.lastfm?.isError ? 'error' : 'success'}
			/>
		</div>

		<!-- 3. ListenBrainz Row -->
		<div class="space-y-4 p-5">
			<div class="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
				<div class="min-w-0">
					<h3 class="text-[1rem] font-medium text-[var(--fs-ink)]">ListenBrainz</h3>
					{#if listenbrainzMirror}
						<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
							Pull inbound plays for user <span class="text-[var(--fs-ink)]">
								{listenbrainzMirror.handle}
							</span>
							· {formatRelativeSync(listenbrainzMirror.lastSyncAt)}
						</p>
					{:else}
						<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
							Poll completed listens and playing-now updates from your ListenBrainz profile.
						</p>
					{/if}
				</div>

				{#if listenbrainzMirror}
					<div class="flex flex-wrap items-center gap-3">
						<div class="mr-1 inline-flex items-center gap-2.5">
							<span class="fs-meta text-[var(--fs-muted)]" id="auto-sync-label-listenbrainz">
								Auto-sync
							</span>
							<button
								type="button"
								role="switch"
								aria-checked={listenbrainzMirror.enabled}
								aria-labelledby="auto-sync-label-listenbrainz"
								disabled={pendingAction.listenbrainz !== null}
								onclick={() => toggleAutoSync('listenbrainz', !listenbrainzMirror.enabled)}
								class="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fs-accent)] disabled:opacity-55 {listenbrainzMirror.enabled
									? 'bg-[var(--fs-accent)]'
									: 'bg-[var(--fs-line)]'}"
							>
								<span
									class="inline-block h-4 w-4 rounded-full transition-transform duration-150 {listenbrainzMirror.enabled
										? 'translate-x-6 bg-[var(--fs-accent-ink)]'
										: 'translate-x-1 bg-[var(--fs-muted)]'}"
								></span>
							</button>
						</div>

						<ActionButton
							type="button"
							pending={pendingAction.listenbrainz === 'sync'}
							pendingLabel="Syncing…"
							disabled={pendingAction.listenbrainz !== null}
							onclick={() => syncProviderNow('listenbrainz')}
							class="fs-btn-ghost min-h-10 text-[0.875rem]"
						>
							Sync now
						</ActionButton>
						<ActionButton
							type="button"
							pending={pendingAction.listenbrainz === 'disconnect'}
							pendingLabel="Disconnecting…"
							disabled={pendingAction.listenbrainz !== null}
							onclick={() => confirmDisconnect('listenbrainz', 'ListenBrainz')}
							class="fs-btn-danger-ghost min-h-10 px-3 text-[0.875rem]"
						>
							Disconnect
						</ActionButton>
					</div>
				{/if}
			</div>

			{#if !listenbrainzMirror}
				<form
					onsubmit={(e) => saveAndSyncHub(e, 'listenbrainz')}
					class="flex flex-col gap-3.5 md:flex-row md:items-end"
				>
					<div class="min-w-0 flex-1 space-y-1.5">
						<label class="fs-label" for="streaming-lb-username">ListenBrainz username</label>
						<input
							id="streaming-lb-username"
							type="text"
							bind:value={lbUsername}
							required
							placeholder="alice_lb"
							class="fs-input w-full"
						/>
					</div>
					<div class="min-w-0 flex-1 space-y-1.5">
						<label class="fs-label" for="streaming-lb-token">User token (optional)</label>
						<input
							id="streaming-lb-token"
							type="password"
							bind:value={lbToken}
							placeholder="••••••••••••"
							class="fs-input w-full"
						/>
					</div>
					<div class="shrink-0">
						<ActionButton
							type="submit"
							pending={pendingAction.listenbrainz === 'save'}
							pendingLabel="Saving…"
							disabled={pendingAction.listenbrainz !== null}
							class="fs-btn-primary min-h-10 w-full text-[0.875rem] whitespace-nowrap md:w-auto"
						>
							Save &amp; sync
						</ActionButton>
					</div>
				</form>
			{/if}

			{#if listenbrainzMirror?.lastError}
				<p role="alert" class="fs-meta text-[var(--fs-danger)]">
					{listenbrainzMirror.lastError}
				</p>
			{/if}
			<StatusBanner
				id="streaming-status-listenbrainz"
				message={statusByProvider.listenbrainz?.text}
				tone={statusByProvider.listenbrainz?.isError ? 'error' : 'success'}
			/>
		</div>
	</div>
</div>
