<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const tabs = [
		{ id: 'privacy', label: 'Privacy & players' },
		{ id: 'collage', label: 'Collage & digest' },
		{ id: 'embeds', label: 'Mastodon pill & embeds' },
		{ id: 'portability', label: 'Import & export' },
		{ id: 'bridges', label: 'Bridges & migration' }
	] as const;

	type SettingsTab = (typeof tabs)[number]['id'];
	let activeTab = $state<SettingsTab>('privacy');
	let copiedKey = $state<string | null>(null);

	// Privacy & Players
	let savingPrivacy = $state(false);
	let privacyStatus = $state<{ text: string; isError: boolean } | null>(null);
	let generatingToken = $state(false);
	let generatedToken = $state<string | null>(null);
	let tokenStatus = $state<{ text: string; isError: boolean } | null>(null);
	let syncingProfile = $state(false);
	let syncStatus = $state<{ text: string; isError: boolean } | null>(null);

	// Collage & Digest
	let collageSize = $state<3 | 4 | 5>(3);
	let collagePeriod = $state<'7d' | '30d' | 'all'>('7d');
	let collageLabels = $state(true);
	let collagePostMastodon = $state(false);
	let postingCollage = $state(false);
	let collageStatus = $state<{ text: string; isError: boolean } | null>(null);

	let digestEnabled = $state(false);
	let digestSize = $state<3 | 4 | 5>(3);
	let digestMastodon = $state(false);
	let digestSaving = $state(false);
	let digestStatus = $state<{ text: string; isError: boolean } | null>(null);

	// Import & Export
	let importMode = $state<'csv' | 'api'>('csv');
	let lastfmFile = $state<File | null>(null);
	let fileInputEl = $state<HTMLInputElement | null>(null);
	let lastfmUsername = $state('');
	let lastfmApiKey = $state('');
	let importing = $state(false);
	let importStatus = $state<{ text: string; isError: boolean } | null>(null);

	// Bridges & Migration
	let atHandle = $state('');
	let atAppPassword = $state('');
	let atSyncOutbound = $state(false);
	let atSyncInbound = $state(true);
	let atSaving = $state(false);
	let atStatus = $state<{ text: string; isError: boolean } | null>(null);

	let akaInput = $state('');
	let moveTargetInput = $state('');
	let migrationSaving = $state(false);
	let migrationStatus = $state<{ text: string; isError: boolean } | null>(null);

	// Confirmation dialog state
	let confirmDialogEl = $state<HTMLDialogElement | null>(null);
	let confirmAction = $state<{
		title: string;
		body: string;
		confirmLabel: string;
		onConfirm: () => Promise<void>;
	} | null>(null);

	let initializedForActor = $state<string | null>(null);
	$effect(() => {
		if (initializedForActor !== data.account.actorId) {
			initializedForActor = data.account.actorId;
			digestEnabled = data.weeklyDigest.enabled;
			digestSize = data.weeklyDigest.size;
			digestMastodon = data.weeklyDigest.postToMastodon;
			atHandle = data.atprotoMirror?.handle ?? '';
			atSyncOutbound = data.atprotoMirror?.syncOutbound ?? false;
			atSyncInbound = data.atprotoMirror?.syncInbound ?? true;
			akaInput = data.alsoKnownAs.join('\n');
		}
	});

	let shortProfileUrl = $derived(
		`${data.publicOrigin}/@${encodeURIComponent(data.account.username)}`
	);
	let collageImageUrl = $derived(
		`/api/v1/actors/${encodeURIComponent(data.account.username)}/collage.png?size=${collageSize}&period=${collagePeriod}&labels=${collageLabels ? '1' : '0'}&v=${data.account.totalScrobbles}`
	);
	let badgeImageUrl = $derived(
		`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.account.username)}/badge.svg`
	);
	let nowPlayingApiUrl = $derived(
		`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.account.username)}/now-playing`
	);
	let postTimeApiUrl = $derived(
		`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.account.username)}/at?ts=2026-12-08T17:15:00Z`
	);
	let pillSnippet = $derived(
		`<fediscrobble-pill origin="${data.publicOrigin}" handle="${data.account.username}"></fediscrobble-pill>`
	);

	function openConfirm(opts: NonNullable<typeof confirmAction>) {
		confirmAction = opts;
		confirmDialogEl?.showModal();
	}

	function closeConfirm() {
		confirmDialogEl?.close();
		confirmAction = null;
	}

	async function runConfirmedAction() {
		const action = confirmAction;
		closeConfirm();
		if (action) await action.onConfirm();
	}

	async function parseJsonSafe<T>(res: Response): Promise<Partial<T> & { message?: string }> {
		try {
			return (await res.json()) as Partial<T> & { message?: string };
		} catch {
			return {};
		}
	}

	async function copyText(key: string, value: string) {
		try {
			await navigator.clipboard.writeText(value);
			copiedKey = key;
			setTimeout(() => {
				if (copiedKey === key) copiedKey = null;
			}, 1800);
		} catch {
			copiedKey = null;
		}
	}

	function handleTabKeydown(e: KeyboardEvent, index: number) {
		let nextIndex: number;
		if (e.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
		else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
		else if (e.key === 'Home') nextIndex = 0;
		else if (e.key === 'End') nextIndex = tabs.length - 1;
		else return;
		e.preventDefault();
		const next = tabs[nextIndex];
		activeTab = next.id;
		document.getElementById(`settings-tab-${next.id}`)?.focus();
	}

	async function savePrivacy(visibility: string, requireFollowApproval?: boolean) {
		savingPrivacy = true;
		privacyStatus = null;
		try {
			const res = await fetch('/api/settings/visibility', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					visibility,
					...(typeof requireFollowApproval === 'boolean' ? { requireFollowApproval } : {})
				})
			});
			const body = await parseJsonSafe<{
				defaultVisibility?: string;
				requireFollowApproval?: boolean;
			}>(res);
			if (!res.ok) {
				privacyStatus = {
					text: body.message || `Could not update privacy settings (${res.status})`,
					isError: true
				};
				return;
			}
			privacyStatus = {
				text:
					body.defaultVisibility === 'followers'
						? 'Saved: Followers-only scope enabled (follow approval automatically turned on).'
						: 'Privacy settings saved.',
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			privacyStatus = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			savingPrivacy = false;
		}
	}

	async function executeTokenGeneration() {
		generatingToken = true;
		tokenStatus = null;
		try {
			const res = await fetch('/api/settings/token', { method: 'POST' });
			const body = await parseJsonSafe<{ token?: string }>(res);
			if (!res.ok || !body.token) {
				tokenStatus = {
					text: body.message || `Token generation failed (${res.status})`,
					isError: true
				};
				return;
			}
			generatedToken = body.token;
			tokenStatus = {
				text: 'Generated a new scrobble token. Copy it now — it is only shown once.',
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			tokenStatus = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			generatingToken = false;
		}
	}

	function handleTokenButtonClick() {
		if (data.account.hasScrobbleToken) {
			openConfirm({
				title: 'Rotate scrobble token?',
				body: 'Rotating your token disconnects third-party ListenBrainz, Audioscrobbler 2.0, and Plex scrobblers using that token until you paste the new token into them (1-tap Android app device tokens stay connected separately).',
				confirmLabel: 'Rotate token',
				onConfirm: executeTokenGeneration
			});
		} else {
			void executeTokenGeneration();
		}
	}

	async function syncMastodonProfile() {
		syncingProfile = true;
		syncStatus = null;
		try {
			const res = await fetch('/api/settings/sync-profile', { method: 'POST' });
			const body = await parseJsonSafe(res);
			if (!res.ok) {
				syncStatus = {
					text: body.message || `Could not sync profile from ${data.account.instanceDomain}.`,
					isError: true
				};
				return;
			}
			await invalidateAll();
			syncStatus = {
				text: `Synced display name and avatar from ${data.account.instanceDomain}.`,
				isError: false
			};
		} catch {
			syncStatus = { text: 'Network error while syncing profile.', isError: true };
		} finally {
			syncingProfile = false;
		}
	}

	async function postCollage() {
		postingCollage = true;
		collageStatus = null;
		try {
			const res = await fetch('/api/collage/post', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					size: collageSize,
					period: collagePeriod,
					showLabels: collageLabels,
					postToMastodon: collagePostMastodon
				})
			});
			const body = await parseJsonSafe<{ mastodonUrl?: string | null; albumCount?: number }>(res);
			if (!res.ok) {
				collageStatus = {
					text: body.message || `Collage post failed (${res.status})`,
					isError: true
				};
				return;
			}
			collageStatus = {
				text: body.mastodonUrl
					? `Published ${collageSize}x${collageSize} collage (${body.albumCount} albums) to Fediverse and ${data.account.instanceDomain}.`
					: collagePostMastodon
						? `Published ${collageSize}x${collageSize} collage to ActivityPub followers (Mastodon cross-post failed — try signing out and back in to grant write:media).`
						: `Published ${collageSize}x${collageSize} collage (${body.albumCount} albums) to ActivityPub followers.`,
				isError: false
			};
		} catch (err) {
			collageStatus = {
				text: err instanceof Error ? err.message : 'Collage publish error',
				isError: true
			};
		} finally {
			postingCollage = false;
		}
	}

	async function saveWeeklyDigest() {
		digestSaving = true;
		digestStatus = null;
		try {
			const res = await fetch('/api/settings/weekly-digest', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					enabled: digestEnabled,
					size: digestSize,
					postToMastodon: digestMastodon
				})
			});
			const body = await parseJsonSafe(res);
			if (!res.ok) {
				digestStatus = {
					text: body.message || `Save failed (${res.status})`,
					isError: true
				};
				return;
			}
			digestStatus = {
				text: digestEnabled
					? `Weekly ${digestSize}x${digestSize} digest enabled (Sundays 18:00 UTC).`
					: 'Weekly auto-digest paused.',
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			digestStatus = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			digestSaving = false;
		}
	}

	async function runLastFmImport(e: SubmitEvent) {
		e.preventDefault();
		importing = true;
		importStatus = null;
		try {
			let res: Response;
			if (importMode === 'csv') {
				if (!lastfmFile) {
					importStatus = { text: 'Choose a Last.fm CSV file first.', isError: true };
					return;
				}
				const form = new FormData();
				form.append('file', lastfmFile);
				res = await fetch('/api/import/lastfm', { method: 'POST', body: form });
			} else {
				res = await fetch('/api/import/lastfm', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						mode: 'api',
						username: lastfmUsername.trim(),
						apiKey: lastfmApiKey.trim() || undefined
					})
				});
			}
			const body = await parseJsonSafe<{
				imported?: number;
				duplicates?: number;
				parsed?: number;
			}>(res);
			if (!res.ok) {
				importStatus = {
					text: body.message || `Import failed (${res.status})`,
					isError: true
				};
				return;
			}
			importStatus = {
				text: `Imported ${body.imported ?? 0} scrobbles (${body.duplicates ?? 0} duplicates skipped out of ${body.parsed ?? 0}).`,
				isError: false
			};
			lastfmFile = null;
			if (fileInputEl) fileInputEl.value = '';
			await invalidateAll();
		} catch (err) {
			importStatus = {
				text: err instanceof Error ? err.message : 'Import error',
				isError: true
			};
		} finally {
			importing = false;
		}
	}

	async function saveAtProtoBridge(e: SubmitEvent) {
		e.preventDefault();
		atSaving = true;
		atStatus = null;
		try {
			const res = await fetch('/api/mirrors/atproto', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					handle: atHandle.trim(),
					appPassword: atAppPassword.trim() || undefined,
					syncOutbound: atSyncOutbound,
					syncInbound: atSyncInbound,
					enabled: true
				})
			});
			const body = await parseJsonSafe<{ mirror?: { handle: string } }>(res);
			if (!res.ok) {
				atStatus = { text: body.message || `Save failed (${res.status})`, isError: true };
				return;
			}
			atAppPassword = '';
			atStatus = {
				text: `Connected ATProto bridge for ${body.mirror?.handle ?? atHandle}.`,
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			atStatus = { text: err instanceof Error ? err.message : 'Network error', isError: true };
		} finally {
			atSaving = false;
		}
	}

	async function syncAtProtoNow() {
		atSaving = true;
		atStatus = null;
		try {
			const res = await fetch('/api/mirrors/atproto/sync', { method: 'POST' });
			const body = await parseJsonSafe<{ imported?: number; duplicates?: number }>(res);
			if (!res.ok) {
				atStatus = { text: body.message || `Sync failed (${res.status})`, isError: true };
				return;
			}
			atStatus = {
				text: `Synced ATProto plays: ${body.imported ?? 0} imported (${body.duplicates ?? 0} already present).`,
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			atStatus = { text: err instanceof Error ? err.message : 'Sync error', isError: true };
		} finally {
			atSaving = false;
		}
	}

	function confirmDisconnectAtProto() {
		openConfirm({
			title: 'Disconnect ATProto bridge?',
			body: 'This removes your saved ATProto handle and encrypted App Password from FediScrobble. Already-imported plays stay in your history.',
			confirmLabel: 'Disconnect bridge',
			onConfirm: async () => {
				atSaving = true;
				atStatus = null;
				try {
					const res = await fetch('/api/mirrors/atproto', { method: 'DELETE' });
					if (!res.ok) {
						atStatus = { text: `Disconnect failed (${res.status})`, isError: true };
						return;
					}
					atHandle = '';
					atAppPassword = '';
					atStatus = { text: 'Disconnected ATProto bridge.', isError: false };
					await invalidateAll();
				} catch (err) {
					atStatus = {
						text: err instanceof Error ? err.message : 'Network error',
						isError: true
					};
				} finally {
					atSaving = false;
				}
			}
		});
	}

	async function saveAlsoKnownAs() {
		migrationSaving = true;
		migrationStatus = null;
		try {
			const uris = akaInput
				.split('\n')
				.map((s) => s.trim())
				.filter(Boolean);
			const res = await fetch('/api/settings/migration', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'set_aka', alsoKnownAs: uris })
			});
			const body = await parseJsonSafe(res);
			if (!res.ok) {
				migrationStatus = { text: body.message || `Save failed (${res.status})`, isError: true };
				return;
			}
			migrationStatus = {
				text: 'Saved alsoKnownAs aliases on your ActivityPub actor.',
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			migrationStatus = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			migrationSaving = false;
		}
	}

	function confirmAccountMove() {
		const target = moveTargetInput.trim();
		if (!target) return;
		openConfirm({
			title: 'Broadcast ActivityPub Move?',
			body: `This sends an irreversible Move activity to all remote followers telling their servers to unfollow you here and follow ${target}. Make sure the target account lists your current actor URI in its alsoKnownAs first.`,
			confirmLabel: 'Broadcast Move',
			onConfirm: async () => {
				migrationSaving = true;
				migrationStatus = null;
				try {
					const res = await fetch('/api/settings/migration', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ action: 'move', targetUri: target })
					});
					const body = await parseJsonSafe<{ movedToUri?: string }>(res);
					if (!res.ok) {
						migrationStatus = {
							text: body.message || `Move failed (${res.status})`,
							isError: true
						};
						return;
					}
					migrationStatus = {
						text: `Broadcasted ActivityPub Move to ${body.movedToUri}.`,
						isError: false
					};
					moveTargetInput = '';
					await invalidateAll();
				} catch (err) {
					migrationStatus = {
						text: err instanceof Error ? err.message : 'Network error',
						isError: true
					};
				} finally {
					migrationSaving = false;
				}
			}
		});
	}

	async function cancelMove() {
		migrationSaving = true;
		migrationStatus = null;
		try {
			const res = await fetch('/api/settings/migration', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'cancel_move' })
			});
			if (!res.ok) {
				migrationStatus = { text: `Cancel failed (${res.status})`, isError: true };
				return;
			}
			migrationStatus = { text: 'Cleared movedTo redirect.', isError: false };
			await invalidateAll();
		} catch (err) {
			migrationStatus = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			migrationSaving = false;
		}
	}
</script>

<svelte:head>
	<title>Settings · FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<div class="mb-6 flex flex-wrap items-end justify-between gap-4">
		<div>
			<h1 class="fs-display">Settings</h1>
			<p class="fs-body mt-1.5 text-[var(--fs-muted)]">
				Manage privacy, connected players, collages, embeds, exports, and federation bridges for
				<span class="font-medium text-[var(--fs-accent)]">{data.account.handle}</span>.
			</p>
		</div>
		<a
			href={resolve('/users/[identifier]', { identifier: data.account.username })}
			class="fs-btn-ghost"
		>
			View public profile
		</a>
	</div>

	<div class="fs-panel overflow-hidden">
		<div role="tablist" aria-label="Account settings" class="fs-tablist px-4 pt-1">
			{#each tabs as tab, idx (tab.id)}
				<button
					type="button"
					role="tab"
					id={`settings-tab-${tab.id}`}
					aria-selected={activeTab === tab.id}
					aria-controls={`settings-panel-${tab.id}`}
					tabindex={activeTab === tab.id ? 0 : -1}
					onclick={() => {
						activeTab = tab.id;
					}}
					onkeydown={(e) => handleTabKeydown(e, idx)}
					class="fs-tab"
				>
					{tab.label}
				</button>
			{/each}
		</div>

		<!-- Panel 1: Privacy & Players -->
		<div
			id="settings-panel-privacy"
			role="tabpanel"
			aria-labelledby="settings-tab-privacy"
			tabindex="0"
			hidden={activeTab !== 'privacy'}
			class="space-y-8 p-6"
		>
			<section class="grid grid-cols-1 gap-6 md:grid-cols-2">
				<div class="min-w-0">
					<h2 class="fs-h2">Privacy &amp; follow approval</h2>
					<p class="fs-meta mt-1 text-[var(--fs-muted)]">
						Choose who can see new scrobbles by default. Switching to
						<strong>Followers only</strong> automatically turns on manual follow approval so strangers
						cannot join your private circle without consent.
					</p>

					<div class="mt-4 space-y-4">
						<div>
							<label
								for="settings-default-vis"
								class="fs-meta block font-medium text-[var(--fs-ink)]"
							>
								Default play scope
							</label>
							<select
								id="settings-default-vis"
								disabled={savingPrivacy}
								value={data.account.defaultVisibility}
								onchange={(e) => savePrivacy(e.currentTarget.value)}
								class="fs-input fs-meta mt-1.5 w-full"
							>
								<option value="public">Public (club charts &amp; relay)</option>
								<option value="unlisted">
									Unlisted (profile, friends &amp; direct API/pills — hidden from Club)
								</option>
								<option value="followers">
									Followers only (private circle · approval required)
								</option>
							</select>
						</div>

						<label class="fs-meta flex items-start gap-2.5 text-[var(--fs-ink)]">
							<input
								type="checkbox"
								disabled={savingPrivacy || data.account.defaultVisibility === 'followers'}
								checked={data.account.requireFollowApproval}
								onchange={(e) =>
									savePrivacy(data.account.defaultVisibility, e.currentTarget.checked)}
								class="mt-0.5 accent-[var(--fs-accent)]"
							/>
							<span>
								Require manual approval for new followers
								<span class="block text-[var(--fs-muted)]">
									{#if data.account.defaultVisibility === 'followers'}
										Locked on while your default scope is Followers only. Review requests in your
										<a href={resolve('/friends')} class="text-[var(--fs-accent)] underline">
											Listening room
										</a>.
									{:else}
										Pending follower requests can be approved or declined in your Listening room.
									{/if}
								</span>
							</span>
						</label>

						{#if privacyStatus}
							<p
								role={privacyStatus.isError ? 'alert' : 'status'}
								class="fs-meta {privacyStatus.isError
									? 'text-[var(--fs-danger)]'
									: 'text-[var(--fs-accent)]'}"
							>
								{privacyStatus.text}
							</p>
						{/if}
					</div>
				</div>

				<div
					class="border-t border-[var(--fs-line)] pt-6 md:border-t-0 md:border-l md:pt-0 md:pl-6"
				>
					<h2 class="fs-h2">Fediverse identity sync</h2>
					<p class="fs-meta mt-1 text-[var(--fs-muted)]">
						Signed in via <strong>{data.account.instanceDomain}</strong>. Refresh your display name
						and avatar from Mastodon and broadcast an ActivityPub <code>Update</code> to followers.
					</p>
					<div class="mt-4 flex flex-wrap items-center gap-3">
						<button
							type="button"
							disabled={syncingProfile}
							onclick={syncMastodonProfile}
							class="fs-btn-ghost"
						>
							{syncingProfile ? 'Syncing…' : `Sync from ${data.account.instanceDomain}`}
						</button>
					</div>
					{#if syncStatus}
						<p
							role={syncStatus.isError ? 'alert' : 'status'}
							class="fs-meta mt-3 {syncStatus.isError
								? 'text-[var(--fs-danger)]'
								: 'text-[var(--fs-accent)]'}"
						>
							{syncStatus.text}
						</p>
					{/if}
				</div>
			</section>

			<section class="border-t border-[var(--fs-line)] pt-6">
				<div class="flex flex-wrap items-center justify-between gap-4">
					<div class="max-w-2xl min-w-0">
						<h2 class="fs-h2">Music players &amp; scrobblers</h2>
						<p class="fs-meta mt-1 text-[var(--fs-muted)]">
							Use the
							<a
								href="https://github.com/jcrabapple/fediscrobble-android"
								target="_blank"
								rel="noopener noreferrer"
								class="font-medium text-[var(--fs-accent)] hover:underline"
							>
								FediScrobble Android app
							</a>
							with 1-tap sign-in, or point Pano Scrobbler, Web Scrobbler, Navidrome, Jellyfin, multi-scrobbler,
							or Plex at
							<code class="font-mono break-all text-[var(--fs-ink)]">{data.publicOrigin}</code> with your
							personal ListenBrainz token.
						</p>
					</div>
					<div class="flex flex-wrap items-center gap-2.5">
						<button
							type="button"
							onclick={() => copyText('origin', data.publicOrigin)}
							class="fs-btn-ghost"
						>
							{copiedKey === 'origin' ? 'Copied server URL' : 'Copy server URL'}
						</button>
						<button
							type="button"
							disabled={generatingToken}
							onclick={handleTokenButtonClick}
							class="fs-btn-primary"
						>
							{generatingToken
								? 'Generating…'
								: data.account.hasScrobbleToken
									? 'Rotate scrobble token'
									: 'Generate scrobble token'}
						</button>
					</div>
				</div>

				<div class="mt-4 rounded-xl border border-[var(--fs-line)] bg-[#090c11]/70 p-4">
					<h3 class="fs-meta font-semibold text-[var(--fs-ink)]">Recommended scrobbling apps</h3>
					<ul class="mt-2.5 grid gap-2.5 sm:grid-cols-2">
						<li>
							<a
								href="https://github.com/jcrabapple/fediscrobble-android"
								target="_blank"
								rel="noopener noreferrer"
								class="flex items-center justify-between gap-3 rounded-lg border border-[var(--fs-line)] bg-[var(--fs-surface)] px-3.5 py-2.5 transition-colors hover:border-[var(--fs-accent)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">
										FediScrobble for Android
									</span>
									<span class="fs-meta block text-[var(--fs-muted)]">
										1-tap sign-in · Dedicated Android app ·
										github.com/jcrabapple/fediscrobble-android
									</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)]"
									aria-hidden="true"
								>
									↗
								</span>
							</a>
						</li>
						<li>
							<a
								href="https://github.com/jcrabapple/fediscrobble#step-3-connect-the-music-apps-you-already-use"
								target="_blank"
								rel="noopener noreferrer"
								class="flex items-center justify-between gap-3 rounded-lg border border-[var(--fs-line)] bg-[var(--fs-surface)] px-3.5 py-2.5 transition-colors hover:border-[var(--fs-accent)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">
										Third-party scrobblers
									</span>
									<span class="fs-meta block text-[var(--fs-muted)]">
										Pano Scrobbler, Web Scrobbler, Navidrome, Jellyfin, Plex · Setup guide
									</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)]"
									aria-hidden="true"
								>
									↗
								</span>
							</a>
						</li>
					</ul>
				</div>

				{#if tokenStatus}
					<p
						role={tokenStatus.isError ? 'alert' : 'status'}
						class="fs-meta mt-3 {tokenStatus.isError
							? 'text-[var(--fs-danger)]'
							: 'text-[var(--fs-accent)]'}"
					>
						{tokenStatus.text}
					</p>
				{/if}

				{#if generatedToken}
					<div class="mt-4 rounded-xl border border-[var(--fs-line)] bg-[#090c11] p-4">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<span class="fs-meta font-medium text-[var(--fs-muted)]">
								Personal scrobble token
							</span>
							<button
								type="button"
								onclick={() => copyText('token', generatedToken ?? '')}
								class="fs-btn-ghost"
							>
								{copiedKey === 'token' ? 'Copied token!' : 'Copy token'}
							</button>
						</div>
						<code class="fs-meta mt-2 block font-mono break-all text-[var(--fs-accent)]">
							{generatedToken}
						</code>
						<div class="fs-meta mt-3 grid gap-2 text-[var(--fs-muted)] sm:grid-cols-2">
							<p>
								ListenBrainz API URL:
								<code class="font-mono text-[var(--fs-ink)]">{data.publicOrigin}</code>
							</p>
							<p class="truncate">
								Plex webhook:
								<code class="font-mono text-[var(--fs-ink)]">
									{data.publicOrigin}/api/webhooks/plex?token={generatedToken}
								</code>
							</p>
						</div>
					</div>
				{/if}
			</section>
		</div>

		<!-- Panel 2: Collage & Digest -->
		<div
			id="settings-panel-collage"
			role="tabpanel"
			aria-labelledby="settings-tab-collage"
			tabindex="0"
			hidden={activeTab !== 'collage'}
			class="grid grid-cols-1 gap-8 p-6 lg:grid-cols-12"
		>
			<div class="min-w-0 lg:col-span-6">
				<img
					src={collageImageUrl}
					alt={`${collageSize}x${collageSize} top albums collage for ${data.account.handle}`}
					class="w-full rounded-xl border border-[var(--fs-line)]"
					loading="lazy"
				/>
			</div>
			<div class="min-w-0 space-y-6 lg:col-span-6">
				<div>
					<h2 class="fs-h2">Album cover collage</h2>
					<p class="fs-meta mt-1 text-[var(--fs-muted)]">
						Generate and publish an immutable PNG album grid with automatic screen-reader alt text.
						Public collage posts include only <strong>public</strong> plays so unlisted and followers-only
						spins stay private.
					</p>
					{#if data.account.defaultVisibility === 'followers'}
						<p class="fs-meta mt-2 text-[var(--fs-gold)]">
							Note: Your default scope is Followers only. Only plays marked public will appear in
							published collages and previews.
						</p>
					{/if}
					<div class="mt-4 flex flex-wrap items-center gap-4">
						<label class="fs-meta flex items-center gap-2 text-[var(--fs-muted)]">
							<span>Grid size</span>
							<select bind:value={collageSize} class="fs-input fs-meta py-1.5">
								<option value={3}>3x3</option>
								<option value={4}>4x4</option>
								<option value={5}>5x5</option>
							</select>
						</label>
						<label class="fs-meta flex items-center gap-2 text-[var(--fs-muted)]">
							<span>Period</span>
							<select bind:value={collagePeriod} class="fs-input fs-meta py-1.5">
								<option value="7d">7 days</option>
								<option value="30d">30 days</option>
								<option value="all">All time</option>
							</select>
						</label>
						<label class="fs-meta flex items-center gap-2 text-[var(--fs-ink)]">
							<input
								type="checkbox"
								bind:checked={collageLabels}
								class="accent-[var(--fs-accent)]"
							/>
							Include album titles
						</label>
					</div>

					<label class="fs-meta mt-4 flex items-center gap-2 text-[var(--fs-ink)]">
						<input
							type="checkbox"
							bind:checked={collagePostMastodon}
							class="accent-[var(--fs-accent)]"
						/>
						Also cross-post this collage to {data.account.instanceDomain}
					</label>

					<div class="mt-5 flex flex-wrap items-center gap-3">
						<button
							type="button"
							disabled={postingCollage}
							onclick={postCollage}
							class="fs-btn-primary"
						>
							{postingCollage ? 'Publishing…' : 'Post collage to Fediverse'}
						</button>
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a
							href={collageImageUrl}
							download={`fediscrobble-${data.account.username}-${collageSize}x${collageSize}-${collagePeriod}.png`}
							class="fs-btn-ghost"
						>
							Download PNG
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
					{#if collageStatus}
						<p
							role={collageStatus.isError ? 'alert' : 'status'}
							class="fs-meta mt-3 {collageStatus.isError
								? 'text-[var(--fs-danger)]'
								: 'text-[var(--fs-accent)]'}"
						>
							{collageStatus.text}
						</p>
					{/if}
				</div>

				<div class="border-t border-[var(--fs-line)] pt-5">
					<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Sunday weekly digest</h3>
					<p class="fs-meta mt-1 text-[var(--fs-muted)]">
						Automatically publish your 7-day public album collage every Sunday at 18:00 UTC.
					</p>
					<div class="fs-meta mt-4 flex flex-wrap items-center gap-4">
						<label class="flex items-center gap-2 text-[var(--fs-ink)]">
							<input
								type="checkbox"
								bind:checked={digestEnabled}
								class="accent-[var(--fs-accent)]"
							/>
							Enable weekly digest
						</label>
						<label class="flex items-center gap-2 text-[var(--fs-muted)]">
							<span>Grid size</span>
							<select bind:value={digestSize} class="fs-input fs-meta py-1.5">
								<option value={3}>3x3</option>
								<option value={4}>4x4</option>
								<option value={5}>5x5</option>
							</select>
						</label>
						<label class="flex items-center gap-2 text-[var(--fs-ink)]">
							<input
								type="checkbox"
								bind:checked={digestMastodon}
								class="accent-[var(--fs-accent)]"
							/>
							Cross-post to {data.account.instanceDomain}
						</label>
						<button
							type="button"
							disabled={digestSaving}
							onclick={saveWeeklyDigest}
							class="fs-btn-ghost"
						>
							Save schedule
						</button>
					</div>
					{#if digestStatus}
						<p
							role={digestStatus.isError ? 'alert' : 'status'}
							class="fs-meta mt-2.5 {digestStatus.isError
								? 'text-[var(--fs-danger)]'
								: 'text-[var(--fs-accent)]'}"
						>
							{digestStatus.text}
						</p>
					{/if}
				</div>
			</div>
		</div>

		<!-- Panel 3: Mastodon Pill & Embeds -->
		<div
			id="settings-panel-embeds"
			role="tabpanel"
			aria-labelledby="settings-tab-embeds"
			tabindex="0"
			hidden={activeTab !== 'embeds'}
			class="space-y-6 p-6"
		>
			<div>
				<h2 class="fs-h2">Enable listening pills on supported clients</h2>
				<p class="fs-meta mt-1 max-w-[65ch] text-[var(--fs-muted)]">
					Add this link to one of your Mastodon profile metadata fields. Your FediScrobble page
					includes a matching <code>rel=&quot;me&quot;</code> back-link for verification, and supported
					clients automatically display your live &amp; post-time listening pills.
				</p>
				<div class="mt-3 flex flex-wrap items-center gap-2.5">
					<code
						class="fs-meta rounded-lg bg-[#090c11] px-3.5 py-2 font-mono break-all text-[var(--fs-accent)]"
					>
						{shortProfileUrl}
					</code>
					<button
						type="button"
						onclick={() => copyText('profile', shortProfileUrl)}
						class="fs-btn-ghost"
					>
						{copiedKey === 'profile' ? 'Copied link!' : 'Copy profile link'}
					</button>
				</div>

				<div class="mt-5 rounded-xl border border-[var(--fs-line)] bg-[#090c11]/70 p-4">
					<h3 class="fs-meta font-semibold text-[var(--fs-ink)]">Supported clients</h3>
					<ul class="mt-2.5 grid gap-2.5 sm:grid-cols-2">
						<li>
							<a
								href="https://solarium.social"
								target="_blank"
								rel="noopener noreferrer"
								class="flex items-center justify-between gap-3 rounded-lg border border-[var(--fs-line)] bg-[var(--fs-surface)] px-3.5 py-2.5 transition-colors hover:border-[var(--fs-accent)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">Solarium</span>
									<span class="fs-meta block text-[var(--fs-muted)]">Web · solarium.social</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)]"
									aria-hidden="true"
								>
									↗
								</span>
							</a>
						</li>
						<li>
							<a
								href="https://github.com/jcrabapple/mammut"
								target="_blank"
								rel="noopener noreferrer"
								class="flex items-center justify-between gap-3 rounded-lg border border-[var(--fs-line)] bg-[var(--fs-surface)] px-3.5 py-2.5 transition-colors hover:border-[var(--fs-accent)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">Mammut</span>
									<span class="fs-meta block text-[var(--fs-muted)]">
										Android · github.com/jcrabapple/mammut
									</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)]"
									aria-hidden="true"
								>
									↗
								</span>
							</a>
						</li>
					</ul>
					<p class="fs-meta mt-3 text-[var(--fs-muted)]">
						Building a Fediverse client?
						<a
							href={resolve('/developers')}
							class="font-medium text-[var(--fs-accent)] hover:underline"
						>
							View the client SDK &amp; integration guide →
						</a>
					</p>
				</div>
			</div>

			<div class="border-t border-[var(--fs-line)] pt-5">
				<h3 class="fs-body font-semibold text-[var(--fs-ink)]">
					Live SVG badge &amp; public CORS endpoints
				</h3>
				<div class="mt-3">
					<img
						src={`/api/v1/actors/${encodeURIComponent(data.account.username)}/badge.svg`}
						alt={`Live listening badge for ${data.account.handle}`}
						class="h-8"
					/>
				</div>
				<dl class="fs-meta mt-4 grid gap-3 sm:grid-cols-2">
					<div>
						<dt class="text-[var(--fs-muted)]">Badge SVG</dt>
						<dd class="mt-0.5 font-mono break-all text-[var(--fs-ink)]">{badgeImageUrl}</dd>
					</div>
					<div>
						<dt class="text-[var(--fs-muted)]">Now playing JSON</dt>
						<dd class="mt-0.5 font-mono break-all text-[var(--fs-ink)]">{nowPlayingApiUrl}</dd>
					</div>
					<div>
						<dt class="text-[var(--fs-muted)]">Post-time lookup JSON</dt>
						<dd class="mt-0.5 font-mono break-all text-[var(--fs-ink)]">{postTimeApiUrl}</dd>
					</div>
					<div>
						<dt class="text-[var(--fs-muted)]">Web component snippet</dt>
						<dd class="mt-0.5 font-mono break-all text-[var(--fs-ink)]">{pillSnippet}</dd>
					</div>
				</dl>
			</div>
		</div>

		<!-- Panel 4: Import & Export -->
		<div
			id="settings-panel-portability"
			role="tabpanel"
			aria-labelledby="settings-tab-portability"
			tabindex="0"
			hidden={activeTab !== 'portability'}
			class="grid grid-cols-1 gap-8 p-6 md:grid-cols-2"
		>
			<div class="min-w-0">
				<h2 class="fs-h2">Import Last.fm history</h2>
				<p class="fs-meta mt-1 text-[var(--fs-muted)]">
					Bring your historical plays into FediScrobble quietly without flooding followers (up to
					10,000 rows per CSV upload).
				</p>

				<div class="fs-tablist mt-4">
					<button
						type="button"
						aria-pressed={importMode === 'csv'}
						onclick={() => {
							importMode = 'csv';
						}}
						class="fs-tab"
					>
						Last.fm CSV file
					</button>
					<button
						type="button"
						aria-pressed={importMode === 'api'}
						onclick={() => {
							importMode = 'api';
						}}
						class="fs-tab"
					>
						Last.fm username API
					</button>
				</div>

				<form onsubmit={runLastFmImport} class="mt-4 space-y-3">
					{#if importMode === 'csv'}
						<div>
							<label
								for="lastfm-csv-file"
								class="fs-meta mb-1.5 block font-medium text-[var(--fs-ink)]"
							>
								Last.fm CSV export file
							</label>
							<input
								id="lastfm-csv-file"
								bind:this={fileInputEl}
								type="file"
								accept=".csv,text/csv"
								onchange={(e) => {
									const files = e.currentTarget.files;
									lastfmFile = files && files.length > 0 ? files[0] : null;
								}}
								class="fs-meta file:fs-meta block w-full text-[var(--fs-muted)] file:mr-3 file:rounded-lg file:border file:border-[var(--fs-control-border)] file:bg-[var(--fs-surface-raised)] file:px-3 file:py-1.5 file:font-medium file:text-[var(--fs-ink)]"
							/>
						</div>
					{:else}
						<div>
							<label
								for="lastfm-api-user"
								class="fs-meta mb-1 block font-medium text-[var(--fs-ink)]"
							>
								Last.fm username
							</label>
							<input
								id="lastfm-api-user"
								type="text"
								bind:value={lastfmUsername}
								required
								placeholder="your_lastfm_username"
								class="fs-input w-full"
							/>
						</div>
						<div>
							<label
								for="lastfm-api-key"
								class="fs-meta mb-1 block font-medium text-[var(--fs-ink)]"
							>
								Last.fm API key (optional if set on server)
							</label>
							<input
								id="lastfm-api-key"
								type="password"
								bind:value={lastfmApiKey}
								placeholder="Optional Last.fm API key"
								class="fs-input w-full"
							/>
						</div>
					{/if}
					<button type="submit" disabled={importing} class="fs-btn-primary">
						{importing ? 'Importing…' : 'Start Last.fm import'}
					</button>
				</form>

				{#if importStatus}
					<p
						role={importStatus.isError ? 'alert' : 'status'}
						class="fs-meta mt-3 {importStatus.isError
							? 'text-[var(--fs-danger)]'
							: 'text-[var(--fs-accent)]'}"
					>
						{importStatus.text}
					</p>
				{/if}
			</div>

			<div>
				<h2 class="fs-h2">Download your archive</h2>
				<p class="fs-meta mt-1 text-[var(--fs-muted)]">
					Your listening history belongs to you. Export every scrobble anytime in standard open
					formats.
				</p>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<div class="mt-5 flex flex-wrap gap-3">
					<a href="/api/export?format=listenbrainz" class="fs-btn-ghost">
						Export ListenBrainz JSON
					</a>
					<a href="/api/export?format=activitystreams" class="fs-btn-ghost">
						Export ActivityStreams JSON-LD
					</a>
				</div>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
				<p class="fs-meta mt-3 text-[var(--fs-muted)]">
					ListenBrainz JSON works with other scrobblers; ActivityStreams JSON-LD is the open
					Fediverse/ActivityPub format for archiving or moving your listening history.
				</p>
			</div>
		</div>

		<!-- Panel 5: Bridges & Migration -->
		<div
			id="settings-panel-bridges"
			role="tabpanel"
			aria-labelledby="settings-tab-bridges"
			tabindex="0"
			hidden={activeTab !== 'bridges'}
			class="grid grid-cols-1 gap-8 p-6 md:grid-cols-2"
		>
			<div class="min-w-0">
				<h2 class="fs-h2">ATProto &amp; teal.fm bridge</h2>
				<p class="fs-meta mt-1 text-[var(--fs-muted)]">
					Two-way sync between <code>fm.teal.feed.play</code> /
					<code>fm.teal.alpha.feed.play</code> records on your Bluesky PDS and FediScrobble. Only
					<strong>public</strong> plays are ever mirrored outbound.
				</p>

				<form onsubmit={saveAtProtoBridge} class="mt-4 space-y-3">
					<div>
						<label for="atproto-handle" class="fs-meta mb-1 block font-medium text-[var(--fs-ink)]">
							ATProto handle or DID
						</label>
						<input
							id="atproto-handle"
							type="text"
							bind:value={atHandle}
							required
							placeholder="you.bsky.social or did:plc:..."
							class="fs-input w-full"
						/>
					</div>
					<div>
						<label
							for="atproto-app-password"
							class="fs-meta mb-1 block font-medium text-[var(--fs-ink)]"
						>
							ATProto App Password
						</label>
						<input
							id="atproto-app-password"
							type="password"
							bind:value={atAppPassword}
							placeholder={data.atprotoMirror?.hasAppPassword
								? 'App password saved (leave blank to keep)'
								: 'Required for outbound mirroring'}
							class="fs-input w-full"
						/>
					</div>
					<div class="fs-meta flex flex-wrap gap-4 text-[var(--fs-ink)]">
						<label class="flex items-center gap-2">
							<input
								type="checkbox"
								bind:checked={atSyncInbound}
								class="accent-[var(--fs-accent)]"
							/>
							Pull inbound plays
						</label>
						<label class="flex items-center gap-2">
							<input
								type="checkbox"
								bind:checked={atSyncOutbound}
								class="accent-[var(--fs-accent)]"
							/>
							Mirror public plays outbound
						</label>
					</div>
					<div class="flex flex-wrap gap-2.5">
						<button type="submit" disabled={atSaving} class="fs-btn-primary"> Save bridge </button>
						{#if data.atprotoMirror}
							<button
								type="button"
								disabled={atSaving}
								onclick={syncAtProtoNow}
								class="fs-btn-ghost"
							>
								Sync now
							</button>
							<button
								type="button"
								disabled={atSaving}
								onclick={confirmDisconnectAtProto}
								class="fs-btn-ghost text-[var(--fs-danger)]"
							>
								Disconnect
							</button>
						{/if}
					</div>
				</form>

				{#if data.atprotoMirror?.lastError}
					<p role="alert" class="fs-meta mt-2.5 text-[var(--fs-danger)]">
						Last error: {data.atprotoMirror.lastError}
					</p>
				{/if}
				{#if atStatus}
					<p
						role={atStatus.isError ? 'alert' : 'status'}
						class="fs-meta mt-2.5 {atStatus.isError
							? 'text-[var(--fs-danger)]'
							: 'text-[var(--fs-accent)]'}"
					>
						{atStatus.text}
					</p>
				{/if}
			</div>

			<div class="space-y-5">
				<div>
					<h2 class="fs-h2">ActivityPub migration &amp; legacy scrobblers</h2>
					<p class="fs-meta mt-1 text-[var(--fs-muted)]">
						Configure <code>alsoKnownAs</code> actor aliases or broadcast an ActivityPub
						<code>Move</code> to transfer followers to another instance.
					</p>
					<label for="aka-uris" class="fs-meta mt-3 block font-medium text-[var(--fs-ink)]">
						Actor aliases (one URI per line)
					</label>
					<textarea
						id="aka-uris"
						rows={2}
						bind:value={akaInput}
						placeholder="https://old.scrobble.example/users/you"
						class="fs-input mt-1.5 w-full"></textarea>
					<button
						type="button"
						disabled={migrationSaving}
						onclick={saveAlsoKnownAs}
						class="fs-btn-ghost mt-2"
					>
						Save aliases
					</button>
				</div>

				<div class="border-t border-[var(--fs-line)] pt-4">
					<label for="move-target" class="fs-meta block font-medium text-[var(--fs-ink)]">
						Move followers to new actor URI
					</label>
					<div class="mt-1.5 flex gap-2">
						<input
							id="move-target"
							type="url"
							bind:value={moveTargetInput}
							placeholder="https://new.scrobble.example/users/you"
							class="fs-input flex-1"
						/>
						<button
							type="button"
							disabled={migrationSaving || !moveTargetInput.trim()}
							onclick={confirmAccountMove}
							class="fs-btn-ghost text-[var(--fs-gold)]"
						>
							Move
						</button>
					</div>
					{#if data.account.movedToUri}
						<button
							type="button"
							disabled={migrationSaving}
							onclick={cancelMove}
							class="fs-meta mt-2 min-h-8 px-2 py-1 text-[var(--fs-muted)] hover:text-[var(--fs-ink)]"
						>
							Cancel move redirect
						</button>
					{/if}
					{#if migrationStatus}
						<p
							role={migrationStatus.isError ? 'alert' : 'status'}
							class="fs-meta mt-2 {migrationStatus.isError
								? 'text-[var(--fs-danger)]'
								: 'text-[var(--fs-accent)]'}"
						>
							{migrationStatus.text}
						</p>
					{/if}
				</div>

				<p class="fs-meta border-t border-[var(--fs-line)] pt-4 text-[var(--fs-muted)]">
					Legacy Audioscrobbler 2.0 endpoint:
					<code class="font-mono text-[var(--fs-ink)]">{data.publicOrigin}/2.0/</code>
				</p>
			</div>
		</div>
	</div>

	<dialog
		bind:this={confirmDialogEl}
		aria-labelledby="confirm-dialog-title"
		class="fs-panel m-auto max-w-md p-6 text-[var(--fs-ink)] backdrop:bg-black/70"
	>
		{#if confirmAction}
			<h2 id="confirm-dialog-title" class="fs-h2">{confirmAction.title}</h2>
			<p class="fs-body mt-2 text-[var(--fs-muted)]">{confirmAction.body}</p>
			<div class="mt-6 flex justify-end gap-3">
				<button type="button" onclick={closeConfirm} class="fs-btn-ghost">Cancel</button>
				<button
					type="button"
					onclick={runConfirmedAction}
					class="fs-btn-primary bg-[var(--fs-danger)] text-[#1a0508] hover:bg-[#ff94a1]"
				>
					{confirmAction.confirmLabel}
				</button>
			</div>
		{/if}
	</dialog>
</main>
