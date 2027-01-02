<script lang="ts">
	import { invalidateAll, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { announcePolite } from '#lib/announcer.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import CollagePreview from '#lib/components/CollagePreview.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import CopyButton from '#lib/components/CopyButton.svelte';
	import DataExportPanel from '#lib/components/DataExportPanel.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import HistoryImporter from '#lib/components/HistoryImporter.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';
	import StreamingSyncPanel from '#lib/components/StreamingSyncPanel.svelte';
	import { motion, setMotionReduced } from '#lib/motion.svelte';
	import { scrollFade } from '#lib/scroll-fade';
	import EditRulesPanel from '#lib/components/EditRulesPanel.svelte';
	import { SETTINGS_TABS, parseSettingsTab, type SettingsTab } from '#lib/settings-tabs';
	import { STATS_PERIODS, type StatsPeriod } from '#lib/stats-period';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const tabs = SETTINGS_TABS;

	let activeTab = $derived<SettingsTab>(parseSettingsTab(page.url.searchParams.get('tab')));
	let neighborOptOutStatus = $state<string | null>(null);
	let motionStatus = $state<string | null>(null);
	let deleteConfirmUsername = $state('');
	let deletingAccount = $state(false);
	let deleteAccountError = $state<string | null>(null);

	async function handleDeleteAccount(e: SubmitEvent) {
		e.preventDefault();
		deleteAccountError = null;
		const confirmTrimmed = deleteConfirmUsername.trim();
		if (confirmTrimmed.toLowerCase() !== data.account.username.toLowerCase()) {
			deleteAccountError = `Type "${data.account.username}" to confirm permanent deletion.`;
			return;
		}
		deletingAccount = true;
		try {
			const res = await fetch('/api/settings/account', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ confirmUsername: confirmTrimmed })
			});
			if (!res.ok) {
				const errBody = await parseJsonSafe<{ message?: string }>(res);
				deleteAccountError = errBody.message ?? 'Could not delete account. Please try again.';
				return;
			}
			window.location.href = '/';
		} catch {
			deleteAccountError = 'Network error while deleting account. Please try again.';
		} finally {
			deletingAccount = false;
		}
	}

	function handleReducedMotionChange(nextReduced: boolean) {
		setMotionReduced(nextReduced);
		const message = nextReduced
			? 'Reduced motion enabled in this browser.'
			: 'Full motion enabled in this browser.';
		motionStatus = message;
		announcePolite(message);
	}

	async function saveNeighborOptOut(hide: boolean) {
		neighborOptOutStatus = null;
		try {
			const res = await fetch('/api/settings/prefs', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ hide_from_neighbors: hide })
			});
			if (!res.ok) {
				neighborOptOutStatus = 'Could not save neighbor preference.';
				return;
			}
			neighborOptOutStatus = hide
				? 'You are hidden from neighbors and recommendations.'
				: 'You can appear in neighbors and recommendations again.';
		} catch {
			neighborOptOutStatus = 'Network error while saving preference.';
		}
	}

	function selectTab(tabId: SettingsTab) {
		activeTab = tabId;
		if (page.url.searchParams.get('tab') !== tabId) {
			const nextUrl = new URL(page.url.href);
			nextUrl.searchParams.set('tab', tabId);
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			void replaceState(nextUrl, page.state);
		}
		if (typeof document !== 'undefined') {
			document
				.getElementById(`settings-tab-${tabId}`)
				?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}
	}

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
	let collagePeriod = $state<StatsPeriod>('7d');
	let collageLabels = $state(true);
	let collagePostMastodon = $state(false);
	let collageMastodonMode = $state<'boost' | 'native'>('boost');
	let postingCollage = $state(false);
	let collageStatus = $state<{ text: string; isError: boolean } | null>(null);

	let digestEnabled = $state(false);
	let digestSize = $state<3 | 4 | 5>(3);
	let digestMastodon = $state(false);
	let digestMastodonMode = $state<'boost' | 'native'>('boost');
	let digestSaving = $state(false);
	let digestStatus = $state<{ text: string; isError: boolean } | null>(null);

	// Bridges & Migration
	let atHandle = $state('');
	let atAppPassword = $state('');
	let atSyncOutbound = $state(true);
	let atSyncInbound = $state(true);
	let showAppPasswordFallback = $state(false);
	let atPendingAction = $state<'oauth' | 'save' | 'sync' | 'disconnect' | null>(null);
	let atBusy = $derived(atPendingAction !== null);
	let atStatus = $state<{ text: string; isError: boolean } | null>(null);
	let atIsOAuthConnected = $derived(Boolean(data.atprotoMirror?.hasOAuthSession));
	let atNeedsOAuthUpgrade = $derived(
		Boolean(
			data.atprotoOAuthEnabled &&
			data.atprotoMirror &&
			!data.atprotoMirror.hasOAuthSession &&
			data.atprotoMirror.hasAppPassword
		)
	);
	let atBridgeErrorIds = $derived(
		[
			data.atprotoMirror?.lastError ? 'atproto-last-error' : '',
			atStatus?.isError && atStatus.text.trim() ? 'atproto-bridge-status' : ''
		]
			.filter(Boolean)
			.join(' ') || undefined
	);
	let atBridgeInvalid = $derived(Boolean(atBridgeErrorIds));

	let handledAtProtoQuery = $state<string | null>(null);
	$effect(() => {
		const atState = page.url.searchParams.get('atproto');
		const atError = page.url.searchParams.get('atproto_error');
		const key = `${atState ?? ''}|${atError ?? ''}`;
		if (key === '|' || handledAtProtoQuery === key) return;
		handledAtProtoQuery = key;

		if (atState === 'upgraded') {
			atStatus = {
				text: 'Upgraded Bluesky / teal.fm bridge to ATProto OAuth and cleared your legacy App Password.',
				isError: false
			};
		} else if (atState === 'connected') {
			atStatus = {
				text: 'Connected Bluesky / teal.fm bridge with ATProto OAuth.',
				isError: false
			};
		} else if (atError) {
			atStatus = { text: atError, isError: true };
		}

		const cleaned = new URL(page.url.href);
		cleaned.searchParams.delete('atproto');
		cleaned.searchParams.delete('atproto_error');
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void replaceState(cleaned, page.state);
	});

	let akaInput = $state('');
	let moveTargetInput = $state('');
	let migrationPendingAction = $state<'aka' | 'move' | 'cancel' | null>(null);
	let migrationBusy = $derived(migrationPendingAction !== null);
	let migrationStatus = $state<{ text: string; isError: boolean } | null>(null);
	let migrationHasError = $derived(
		Boolean(migrationStatus?.isError && migrationStatus.text.trim())
	);

	// Confirmation dialog state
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
			digestMastodonMode = data.weeklyDigest.postToMastodon
				? (data.weeklyDigest.mastodonMode ?? 'boost')
				: 'boost';
			atHandle = data.atprotoMirror?.handle ?? '';
			atSyncOutbound = data.atprotoMirror?.syncOutbound ?? data.atprotoOAuthEnabled;
			atSyncInbound = data.atprotoMirror?.syncInbound ?? true;
			showAppPasswordFallback = !data.atprotoOAuthEnabled;
			akaInput = data.alsoKnownAs.join('\n');
		}
	});

	let shortProfileUrl = $derived(
		`${data.publicOrigin}/@${encodeURIComponent(data.account.username)}`
	);
	let collageImageUrl = $derived(
		`/api/v1/actors/${encodeURIComponent(data.account.username)}/collage.png?size=${collageSize}&period=${collagePeriod}&labels=${collageLabels ? '1' : '0'}&public_only=1&v=${data.account.totalScrobbles}`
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
	}

	function closeConfirm() {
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

	function handleTabKeydown(e: KeyboardEvent, index: number) {
		let nextIndex: number;
		if (e.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
		else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
		else if (e.key === 'Home') nextIndex = 0;
		else if (e.key === 'End') nextIndex = tabs.length - 1;
		else return;
		e.preventDefault();
		const next = tabs[nextIndex];
		selectTab(next.id);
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
					postToMastodon: collagePostMastodon,
					...(collagePostMastodon ? { mastodonMode: collageMastodonMode } : {})
				})
			});
			const body = await parseJsonSafe<{
				mastodonUrl?: string | null;
				mastodonWarning?: string | null;
				albumCount?: number;
			}>(res);
			if (!res.ok) {
				collageStatus = {
					text: body.message || `Collage post failed (${res.status})`,
					isError: true
				};
				return;
			}
			collageStatus = {
				text: body.mastodonUrl
					? collageMastodonMode === 'boost'
						? `Published ${collageSize}x${collageSize} collage (${body.albumCount} albums) to your followers and boosted it on ${data.account.instanceDomain}.`
						: `Published ${collageSize}x${collageSize} collage (${body.albumCount} albums) to your followers and ${data.account.instanceDomain}.`
					: collagePostMastodon
						? `Published ${collageSize}x${collageSize} collage to your followers. ${body.mastodonWarning || `Cross-posting to ${data.account.instanceDomain} failed — try signing out and back in to re-authorize.`}`
						: `Published ${collageSize}x${collageSize} collage (${body.albumCount} albums) to your followers.`,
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
					postToMastodon: digestMastodon,
					...(digestMastodon ? { mastodonMode: digestMastodonMode } : {})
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

	async function startAtProtoOAuth(overrideHandle?: string) {
		if (atPendingAction !== null) return;
		if (!data.atprotoOAuthEnabled) {
			atStatus = {
				text: 'One-click Bluesky OAuth requires a public HTTPS origin. Use the App Password fallback below.',
				isError: true
			};
			showAppPasswordFallback = true;
			return;
		}
		const handleToUse = (overrideHandle ?? atHandle).trim() || data.atprotoMirror?.handle || '';
		if (!handleToUse) {
			atStatus = {
				text: 'Enter your Bluesky handle (e.g. alice.bsky.social) to connect.',
				isError: true
			};
			return;
		}
		atPendingAction = 'oauth';
		atStatus = null;
		try {
			const res = await fetch('/api/mirrors/atproto/oauth/start', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					handle: handleToUse,
					syncInbound: atSyncInbound,
					syncOutbound: atSyncOutbound
				})
			});
			const body = await parseJsonSafe<{ authorizeUrl?: string }>(res);
			if (!res.ok || !body.authorizeUrl) {
				atStatus = {
					text: body.message || `Could not start Bluesky OAuth (${res.status})`,
					isError: true
				};
				return;
			}
			window.location.assign(body.authorizeUrl);
		} catch (err) {
			atStatus = { text: err instanceof Error ? err.message : 'Network error', isError: true };
		} finally {
			atPendingAction = null;
		}
	}

	async function saveAtProtoPreferences() {
		if (!data.atprotoMirror || atPendingAction !== null) return;
		atPendingAction = 'save';
		atStatus = null;
		try {
			const res = await fetch('/api/mirrors/atproto', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					handle: data.atprotoMirror.handle,
					syncOutbound: atSyncOutbound,
					syncInbound: atSyncInbound,
					enabled: true
				})
			});
			const body = await parseJsonSafe<{ mirror?: { handle: string } }>(res);
			if (!res.ok) {
				atStatus = { text: body.message || `Save failed (${res.status})`, isError: true };
				atSyncInbound = data.atprotoMirror.syncInbound;
				atSyncOutbound = data.atprotoMirror.syncOutbound;
				return;
			}
			atStatus = {
				text: 'Updated Bluesky / teal.fm sync preferences.',
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			atStatus = { text: err instanceof Error ? err.message : 'Network error', isError: true };
		} finally {
			atPendingAction = null;
		}
	}

	async function saveAtProtoBridge(e: SubmitEvent) {
		e.preventDefault();
		if (atPendingAction !== null) return;
		atPendingAction = 'save';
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
				text: `Connected Bluesky / teal.fm bridge for ${body.mirror?.handle ?? atHandle}.`,
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			atStatus = { text: err instanceof Error ? err.message : 'Network error', isError: true };
		} finally {
			atPendingAction = null;
		}
	}

	async function syncAtProtoNow() {
		if (atPendingAction !== null) return;
		atPendingAction = 'sync';
		atStatus = null;
		try {
			const res = await fetch('/api/mirrors/atproto/sync', { method: 'POST' });
			const body = await parseJsonSafe<{ imported?: number; duplicates?: number }>(res);
			if (!res.ok) {
				atStatus = { text: body.message || `Sync failed (${res.status})`, isError: true };
				return;
			}
			atStatus = {
				text: `Synced Bluesky / teal.fm plays: ${body.imported ?? 0} imported (${body.duplicates ?? 0} already present).`,
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			atStatus = { text: err instanceof Error ? err.message : 'Sync error', isError: true };
		} finally {
			atPendingAction = null;
		}
	}

	function confirmDisconnectAtProto() {
		openConfirm({
			title: 'Disconnect Bluesky / teal.fm bridge?',
			body: 'This revokes and removes your saved Bluesky handle and encrypted OAuth tokens or App Password from FediScrobble. Already-imported plays stay in your history.',
			confirmLabel: 'Disconnect bridge',
			onConfirm: async () => {
				if (atPendingAction !== null) return;
				atPendingAction = 'disconnect';
				atStatus = null;
				try {
					const res = await fetch('/api/mirrors/atproto', { method: 'DELETE' });
					if (!res.ok) {
						atStatus = { text: `Disconnect failed (${res.status})`, isError: true };
						return;
					}
					atHandle = '';
					atAppPassword = '';
					atStatus = { text: 'Disconnected Bluesky / teal.fm bridge.', isError: false };
					await invalidateAll();
				} catch (err) {
					atStatus = {
						text: err instanceof Error ? err.message : 'Network error',
						isError: true
					};
				} finally {
					atPendingAction = null;
				}
			}
		});
	}

	async function saveAlsoKnownAs() {
		if (migrationPendingAction !== null) return;
		migrationPendingAction = 'aka';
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
				text: 'Saved account aliases for migration.',
				isError: false
			};
			await invalidateAll();
		} catch (err) {
			migrationStatus = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			migrationPendingAction = null;
		}
	}

	function confirmAccountMove() {
		const target = moveTargetInput.trim();
		if (!target) return;
		openConfirm({
			title: 'Move followers to new account?',
			body: `This sends an irreversible move notice to all remote followers telling their servers to unfollow you here and follow ${target}. Make sure your new account already lists this profile as an alias first.`,
			confirmLabel: 'Move followers',
			onConfirm: async () => {
				if (migrationPendingAction !== null) return;
				migrationPendingAction = 'move';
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
						text: `Started moving followers to ${body.movedToUri}.`,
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
					migrationPendingAction = null;
				}
			}
		});
	}

	async function cancelMove() {
		if (migrationPendingAction !== null) return;
		migrationPendingAction = 'cancel';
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
			migrationStatus = { text: 'Cleared account move redirect.', isError: false };
			await invalidateAll();
		} catch (err) {
			migrationStatus = {
				text: err instanceof Error ? err.message : 'Network error',
				isError: true
			};
		} finally {
			migrationPendingAction = null;
		}
	}
</script>

<svelte:head>
	<title>Settings · FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<div class="mb-6">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<h1 class="fs-display">Settings</h1>
			<a
				href={resolve('/users/[identifier]', { identifier: data.account.username })}
				class="fs-btn-ghost shrink-0"
			>
				View public profile
			</a>
		</div>
		<p class="fs-meta mt-2 max-w-[64ch] [text-wrap:pretty] text-[var(--fs-muted)]">
			Manage privacy, connected players, streaming sync, and federation bridges for
			<span class="font-medium [overflow-wrap:anywhere] text-[var(--fs-accent)]">
				{data.account.handle}
			</span>.
		</p>
	</div>

	<div class="fs-panel overflow-hidden">
		<div class="border-b border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/30">
			<div
				role="tablist"
				aria-label="Account settings"
				use:scrollFade
				class="fs-tablist fs-scroll-fade border-b-0 px-3 pt-1 sm:px-4"
			>
				{#each tabs as tab, idx (tab.id)}
					<button
						type="button"
						role="tab"
						id={`settings-tab-${tab.id}`}
						aria-selected={activeTab === tab.id}
						aria-controls={`settings-panel-${tab.id}`}
						tabindex={activeTab === tab.id ? 0 : -1}
						onclick={() => {
							selectTab(tab.id);
						}}
						onkeydown={(e) => handleTabKeydown(e, idx)}
						class="fs-tab"
					>
						{tab.label}
					</button>
				{/each}
			</div>
		</div>

		<!-- Panel 1: Privacy & Players -->
		<div
			id="settings-panel-privacy"
			role="tabpanel"
			aria-labelledby="settings-tab-privacy"
			tabindex="0"
			hidden={activeTab !== 'privacy'}
			class="space-y-6 p-5 sm:space-y-7 sm:p-6"
		>
			<section class="grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-8">
				<div class="min-w-0">
					<h2 class="fs-h2">Privacy &amp; follow approval</h2>
					<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
						Choose who can see new scrobbles by default. Switching to
						<strong class="text-[var(--fs-ink)]">Followers only</strong> automatically turns on manual
						follow approval for your private circle.
					</p>

					<div class="mt-4 space-y-3.5">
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

						<div
							class="fs-meta flex items-start gap-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/40 p-3.5 text-[var(--fs-ink)] transition-colors hover:border-[var(--fs-control-border)]/70"
						>
							<input
								id="require-follow-approval"
								type="checkbox"
								aria-describedby="require-follow-approval-desc"
								disabled={savingPrivacy || data.account.defaultVisibility === 'followers'}
								checked={data.account.requireFollowApproval}
								onchange={(e) =>
									savePrivacy(data.account.defaultVisibility, e.currentTarget.checked)}
								class="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--fs-accent)]"
							/>
							<div class="min-w-0">
								<label
									for="require-follow-approval"
									class="block cursor-pointer font-medium text-[var(--fs-ink)]"
								>
									Require manual approval for new followers
								</label>
								<p
									id="require-follow-approval-desc"
									class="mt-0.5 [text-wrap:pretty] text-[var(--fs-muted)]"
								>
									{#if data.account.defaultVisibility === 'followers'}
										Locked on while your default scope is Followers only. Review requests in your
										<a href={resolve('/friends')} class="fs-link"> Listening room </a>.
									{:else}
										Approve or decline pending requests in your
										<a href={resolve('/friends')} class="fs-link"> Listening room </a>.
									{/if}
								</p>
							</div>
						</div>

						<StatusBanner
							message={privacyStatus?.text}
							tone={privacyStatus?.isError ? 'error' : 'success'}
						/>
					</div>
				</div>

				<div
					class="border-t border-[var(--fs-line)] pt-6 md:border-t-0 md:border-l md:pt-0 md:pl-8"
				>
					<h2 class="fs-h2">Fediverse identity sync</h2>
					<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
						Signed in via <strong class="text-[var(--fs-ink)]">
							{data.account.instanceDomain}
						</strong>. Refresh your display name and avatar from Mastodon and share the update with
						your followers.
					</p>
					<div class="mt-4">
						<ActionButton
							type="button"
							pending={syncingProfile}
							pendingLabel="Syncing…"
							onclick={syncMastodonProfile}
							class="fs-btn-ghost min-h-10 w-full sm:w-auto"
						>
							Sync from {data.account.instanceDomain}
						</ActionButton>
					</div>
					<StatusBanner
						message={syncStatus?.text}
						tone={syncStatus?.isError ? 'error' : 'success'}
						class="mt-3"
					/>
				</div>
			</section>

			<section class="border-t border-[var(--fs-line)] pt-6">
				<div class="max-w-2xl min-w-0">
					<h2 class="fs-h2">Music players &amp; scrobblers</h2>
					<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
						Use the
						<a
							href="https://github.com/jcrabapple/fediscrobble-android"
							target="_blank"
							rel="noopener noreferrer"
							class="fs-link"
						>
							FediScrobble Android app
						</a>
						with 1-tap sign-in, or connect Pano Scrobbler, Web Scrobbler, Navidrome, Jellyfin, multi-scrobbler,
						or Plex using your server URL and ListenBrainz token.
					</p>
				</div>

				<div class="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
					<div
						class="flex min-w-0 flex-1 items-center justify-between gap-2.5 rounded-xl border border-[var(--fs-line)] bg-[#090c11] px-3.5 py-2"
					>
						<div class="min-w-0">
							<span
								class="block text-[0.6875rem] font-medium tracking-wide text-[var(--fs-muted)] uppercase"
							>
								Server URL
							</span>
							<code
								class="fs-meta block font-mono [overflow-wrap:anywhere] text-[var(--fs-accent)]"
							>
								{data.publicOrigin}
							</code>
						</div>
						<CopyButton
							text={data.publicOrigin}
							label="Copy"
							copiedLabel="Copied"
							successAnnouncement="Copied server URL"
							class="fs-btn-ghost min-h-8 shrink-0 px-3 py-1 text-xs"
						/>
					</div>

					<ActionButton
						type="button"
						pending={generatingToken}
						pendingLabel="Generating…"
						onclick={handleTokenButtonClick}
						class="fs-btn-primary min-h-11 w-full shrink-0 text-[0.875rem] sm:w-auto"
					>
						{data.account.hasScrobbleToken ? 'Rotate scrobble token' : 'Generate scrobble token'}
					</ActionButton>
				</div>

				<StatusBanner
					message={tokenStatus?.text}
					tone={tokenStatus?.isError ? 'error' : 'success'}
					class="mt-3"
				/>

				{#if generatedToken}
					{@const plexWebhookUrl = `${data.publicOrigin}/api/webhooks/plex?token=${generatedToken}`}
					<div class="mt-4 rounded-xl border border-[var(--fs-accent)]/35 bg-[#090c11] p-4">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<span class="fs-meta font-medium text-[var(--fs-muted)]">
								Personal scrobble token
							</span>
							<CopyButton
								text={generatedToken}
								label="Copy token"
								copiedLabel="Copied token!"
								successAnnouncement="Copied scrobble token"
								class="fs-btn-ghost min-h-8 px-3 py-1 text-xs"
							/>
						</div>
						<code class="fs-meta mt-2 block font-mono break-all text-[var(--fs-accent)]">
							{generatedToken}
						</code>
						<div class="fs-meta mt-3 grid grid-cols-1 gap-2 text-[var(--fs-muted)] sm:grid-cols-2">
							<p class="min-w-0 break-all">
								ListenBrainz API URL:
								<code class="font-mono text-[var(--fs-ink)]">{data.publicOrigin}</code>
							</p>
							<div class="flex min-w-0 flex-wrap items-start justify-between gap-2">
								<p class="min-w-0 break-all">
									Plex webhook:
									<code class="font-mono text-[var(--fs-ink)]">{plexWebhookUrl}</code>
								</p>
								<CopyButton
									text={plexWebhookUrl}
									label="Copy webhook URL"
									copiedLabel="Copied webhook URL!"
									successAnnouncement="Copied Plex webhook URL"
									class="fs-btn-ghost min-h-8 shrink-0 px-3 py-1 text-xs"
								/>
							</div>
						</div>
					</div>
				{/if}

				<div class="mt-6">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<h3 class="fs-meta font-semibold text-[var(--fs-muted)]">Apps &amp; extensions</h3>
						<a href={resolve('/apps')} class="fs-link fs-meta">
							View all apps &amp; guides <span aria-hidden="true">→</span>
						</a>
					</div>
					<ul class="mt-2.5 grid gap-3 sm:grid-cols-2">
						<li>
							<a
								href="https://github.com/jcrabapple/fediscrobble-android/releases"
								target="_blank"
								rel="noopener noreferrer"
								class="group flex items-center justify-between gap-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/55 px-4 py-3 transition-colors hover:border-[var(--fs-accent)]/60 hover:bg-[var(--fs-surface-raised)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">
										FediScrobble for Android
									</span>
									<span class="fs-meta mt-0.5 block [text-wrap:pretty] text-[var(--fs-muted)]">
										Dedicated Android app with 1-tap sign-in
									</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)] transition-transform group-hover:translate-x-0.5"
									aria-hidden="true"
								>
									↗
								</span>
							</a>
						</li>
						<li>
							<a
								href="https://github.com/jcrabapple/fediscrobble-extension/releases"
								target="_blank"
								rel="noopener noreferrer"
								class="group flex items-center justify-between gap-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/55 px-4 py-3 transition-colors hover:border-[var(--fs-accent)]/60 hover:bg-[var(--fs-surface-raised)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">
										Browser extension
									</span>
									<span class="fs-meta mt-0.5 block [text-wrap:pretty] text-[var(--fs-muted)]">
										Chrome, Brave, Edge &amp; Firefox (YouTube Music, Spotify, Bandcamp…)
									</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)] transition-transform group-hover:translate-x-0.5"
									aria-hidden="true"
								>
									↗
								</span>
							</a>
						</li>
						<li>
							<a
								href="https://github.com/jcrabapple/fediscrobble-desktop/releases"
								target="_blank"
								rel="noopener noreferrer"
								class="group flex items-center justify-between gap-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/55 px-4 py-3 transition-colors hover:border-[var(--fs-accent)]/60 hover:bg-[var(--fs-surface-raised)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">
										Desktop tray app
									</span>
									<span class="fs-meta mt-0.5 block [text-wrap:pretty] text-[var(--fs-muted)]">
										macOS, Linux &amp; Windows with 1-click browser sign-in
									</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)] transition-transform group-hover:translate-x-0.5"
									aria-hidden="true"
								>
									↗
								</span>
							</a>
						</li>
						<li>
							<a
								href={resolve('/apps')}
								class="group flex items-center justify-between gap-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/55 px-4 py-3 transition-colors hover:border-[var(--fs-accent)]/60 hover:bg-[var(--fs-surface-raised)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">
										Third-party scrobblers
									</span>
									<span class="fs-meta mt-0.5 block [text-wrap:pretty] text-[var(--fs-muted)]">
										Pano Scrobbler, Web Scrobbler, Navidrome, Jellyfin &amp; Plex
									</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)] transition-transform group-hover:translate-x-0.5"
									aria-hidden="true"
								>
									→
								</span>
							</a>
						</li>
					</ul>
				</div>
			</section>
			<section
				class="mt-6 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/40 p-4"
			>
				<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Taste neighbors opt-out</h3>
				<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
					When enabled, your listening history is excluded from every listener's neighbors and
					recommendations panel.
				</p>
				<label class="fs-meta mt-3 flex items-center gap-2 text-[var(--fs-ink)]">
					<input
						type="checkbox"
						checked={data.hideFromNeighbors}
						onchange={(e) => void saveNeighborOptOut(e.currentTarget.checked)}
						class="h-4 w-4 shrink-0 cursor-pointer accent-[var(--fs-accent)]"
					/>
					Hide me from neighbors &amp; recommendations
				</label>
				{#if neighborOptOutStatus}
					<p class="fs-meta mt-2 text-[var(--fs-muted)]" role="status">{neighborOptOutStatus}</p>
				{/if}
			</section>
			<section
				class="mt-6 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/40 p-4"
			>
				<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Display &amp; motion</h3>
				<p
					id="settings-reduce-motion-desc"
					class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]"
				>
					Pause decorative animations such as the spinning vinyl disc, now-playing equalizer bars,
					and drawer slide-in transitions. Defaults to your device's reduced motion setting and is
					saved locally in this browser.
				</p>
				<label
					for="settings-reduce-motion"
					class="fs-meta mt-3 flex cursor-pointer items-center gap-2 text-[var(--fs-ink)]"
				>
					<input
						id="settings-reduce-motion"
						type="checkbox"
						aria-describedby="settings-reduce-motion-desc"
						checked={motion.reduced}
						onchange={(e) => handleReducedMotionChange(e.currentTarget.checked)}
						class="h-4 w-4 shrink-0 cursor-pointer accent-[var(--fs-accent)]"
					/>
					Reduce motion
				</label>
				{#if motionStatus}
					<p class="fs-meta mt-2 text-[var(--fs-muted)]" role="status">{motionStatus}</p>
				{/if}
			</section>

			<section
				class="mt-6 rounded-xl border border-[var(--fs-danger)]/45 bg-[var(--fs-danger)]/5 p-4"
			>
				<h3 class="fs-body font-semibold text-[var(--fs-danger)]">Danger zone — Delete account</h3>
				<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
					Permanently delete your account, all scrobbles, loved tracks, tags, edit rules, collages,
					and API tokens from this server. FediScrobble will also send a signed ActivityPub
					<code class="font-mono text-[var(--fs-ink)]">Delete</code> notice to your followers and subscribed
					relays, and attempt to revoke connected Mastodon and ATProto tokens. This cannot be undone.
				</p>
				<form
					onsubmit={handleDeleteAccount}
					class="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
				>
					<div class="min-w-0 flex-1">
						<label
							for="delete-account-confirm"
							class="fs-meta block font-medium text-[var(--fs-ink)]"
						>
							Type <strong class="font-mono">{data.account.username}</strong> to confirm
						</label>
						<input
							id="delete-account-confirm"
							type="text"
							autocomplete="off"
							bind:value={deleteConfirmUsername}
							placeholder={data.account.username}
							class="fs-input fs-meta mt-1.5 w-full"
						/>
					</div>
					<ActionButton
						type="submit"
						pending={deletingAccount}
						pendingLabel="Deleting…"
						disabled={deleteConfirmUsername.trim().toLowerCase() !==
							data.account.username.toLowerCase()}
						class="min-h-10 shrink-0 rounded-lg border border-[var(--fs-danger)]/60 bg-[var(--fs-danger)] px-4 py-2 text-sm font-semibold text-[#1a0508] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
					>
						Delete account
					</ActionButton>
				</form>
				<StatusBanner message={deleteAccountError} tone="error" class="mt-3" />
			</section>
		</div>

		<!-- Panel 2: Collage & Digest -->
		<div
			id="settings-panel-collage"
			role="tabpanel"
			aria-labelledby="settings-tab-collage"
			tabindex="0"
			hidden={activeTab !== 'collage'}
			class="grid grid-cols-1 gap-6 p-5 sm:gap-8 sm:p-6 lg:grid-cols-12"
		>
			<div class="min-w-0 lg:col-span-6">
				<CollagePreview
					src={collageImageUrl}
					alt={`${collageSize}x${collageSize} top albums collage for ${data.account.handle}`}
				/>
			</div>
			<div class="min-w-0 space-y-6 lg:col-span-6">
				<div>
					<h2 class="fs-h2">Album cover collage</h2>
					<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
						Generate and publish an immutable PNG album grid with automatic screen-reader alt text.
						Public collage posts include only <strong class="text-[var(--fs-ink)]">public</strong> plays
						so unlisted and followers-only spins stay private.
					</p>
					{#if data.account.defaultVisibility === 'followers'}
						<p class="fs-meta mt-2 text-[var(--fs-gold)]">
							Note: Your default scope is Followers only. Only plays marked public will appear in
							published collages and previews.
						</p>
					{/if}
					<div class="mt-4 grid grid-cols-2 gap-3 sm:max-w-sm">
						<label class="fs-meta flex flex-col gap-1.5 text-[var(--fs-muted)]">
							<span class="font-medium text-[var(--fs-ink)]">Grid size</span>
							<select bind:value={collageSize} class="fs-input fs-meta w-full py-1.5">
								<option value={3}>3x3</option>
								<option value={4}>4x4</option>
								<option value={5}>5x5</option>
							</select>
						</label>
						<label class="fs-meta flex flex-col gap-1.5 text-[var(--fs-muted)]">
							<span class="font-medium text-[var(--fs-ink)]">Period</span>
							<select bind:value={collagePeriod} class="fs-input fs-meta w-full py-1.5">
								{#each STATS_PERIODS as p (p.value)}
									<option value={p.value}>{p.label}</option>
								{/each}
							</select>
						</label>
					</div>

					<div class="mt-4 space-y-2.5">
						<label class="fs-meta flex cursor-pointer items-center gap-2.5 text-[var(--fs-ink)]">
							<input
								type="checkbox"
								bind:checked={collageLabels}
								class="h-4 w-4 shrink-0 cursor-pointer accent-[var(--fs-accent)]"
							/>
							Include album titles
						</label>

						<label class="fs-meta flex cursor-pointer items-center gap-2.5 text-[var(--fs-ink)]">
							<input
								type="checkbox"
								bind:checked={collagePostMastodon}
								class="h-4 w-4 shrink-0 cursor-pointer accent-[var(--fs-accent)]"
							/>
							Also cross-post this collage to {data.account.instanceDomain}
						</label>
						{#if collagePostMastodon}
							<fieldset
								class="fs-meta space-y-1.5 rounded-[var(--fs-radius-md)] border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-3 text-[var(--fs-muted)]"
							>
								<legend class="px-1 font-medium text-[var(--fs-ink)]">Cross-post mode</legend>
								<label class="flex cursor-pointer items-start gap-2">
									<input
										type="radio"
										name="collage-mastodon-mode"
										value="boost"
										bind:group={collageMastodonMode}
										class="mt-0.5 accent-[var(--fs-accent)]"
									/>
									<span>
										<span class="font-medium text-[var(--fs-ink)]">Boost FediScrobble post</span>
										— Boosts your FediScrobble post on Mastodon so followers of both accounts only see
										it once.
									</span>
								</label>
								<label class="flex cursor-pointer items-start gap-2">
									<input
										type="radio"
										name="collage-mastodon-mode"
										value="native"
										bind:group={collageMastodonMode}
										class="mt-0.5 accent-[var(--fs-accent)]"
									/>
									<span>
										<span class="font-medium text-[var(--fs-ink)]">Post natively to Mastodon</span>
										— Publishes a separate native post from your Mastodon account with cover art attached.
									</span>
								</label>
							</fieldset>
						{/if}
					</div>

					<div class="mt-5 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
						<ActionButton
							type="button"
							pending={postingCollage}
							pendingLabel="Publishing…"
							onclick={postCollage}
							class="fs-btn-primary min-h-10 w-full text-[0.875rem] sm:w-auto"
						>
							Post collage to Fediverse
						</ActionButton>
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a
							href={collageImageUrl}
							download={`fediscrobble-${data.account.username}-${collageSize}x${collageSize}-${collagePeriod}.png`}
							class="fs-btn-ghost min-h-10 w-full sm:w-auto"
						>
							Download PNG
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
					<StatusBanner
						message={collageStatus?.text}
						tone={collageStatus?.isError ? 'error' : 'success'}
						class="mt-3"
					/>
				</div>

				<div class="border-t border-[var(--fs-line)] pt-5">
					<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Sunday weekly digest</h3>
					<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
						Automatically publish your 7-day public album collage every Sunday at 18:00 UTC.
					</p>
					<div class="fs-meta mt-4 space-y-3">
						<label class="flex cursor-pointer items-center gap-2.5 text-[var(--fs-ink)]">
							<input
								type="checkbox"
								bind:checked={digestEnabled}
								class="h-4 w-4 shrink-0 cursor-pointer accent-[var(--fs-accent)]"
							/>
							Enable weekly digest
						</label>
						<label class="flex cursor-pointer items-center gap-2.5 text-[var(--fs-ink)]">
							<input
								type="checkbox"
								bind:checked={digestMastodon}
								class="h-4 w-4 shrink-0 cursor-pointer accent-[var(--fs-accent)]"
							/>
							Cross-post to {data.account.instanceDomain}
						</label>
						{#if digestMastodon}
							<fieldset
								class="fs-meta space-y-1.5 rounded-[var(--fs-radius-md)] border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-3 text-[var(--fs-muted)]"
							>
								<legend class="px-1 font-medium text-[var(--fs-ink)]">Cross-post mode</legend>
								<label class="flex cursor-pointer items-start gap-2">
									<input
										type="radio"
										name="digest-mastodon-mode"
										value="boost"
										bind:group={digestMastodonMode}
										class="mt-0.5 accent-[var(--fs-accent)]"
									/>
									<span>
										<span class="font-medium text-[var(--fs-ink)]">Boost FediScrobble post</span>
										— Boosts your FediScrobble post on Mastodon so followers of both accounts only see
										it once.
									</span>
								</label>
								<label class="flex cursor-pointer items-start gap-2">
									<input
										type="radio"
										name="digest-mastodon-mode"
										value="native"
										bind:group={digestMastodonMode}
										class="mt-0.5 accent-[var(--fs-accent)]"
									/>
									<span>
										<span class="font-medium text-[var(--fs-ink)]">Post natively to Mastodon</span>
										— Publishes a separate native post from your Mastodon account with cover art attached.
									</span>
								</label>
							</fieldset>
						{/if}
						<div class="flex flex-wrap items-end gap-3 pt-1">
							<label class="flex flex-col gap-1.5 text-[var(--fs-muted)]">
								<span class="font-medium text-[var(--fs-ink)]">Grid size</span>
								<select bind:value={digestSize} class="fs-input fs-meta py-1.5">
									<option value={3}>3x3</option>
									<option value={4}>4x4</option>
									<option value={5}>5x5</option>
								</select>
							</label>
							<ActionButton
								type="button"
								pending={digestSaving}
								pendingLabel="Saving…"
								onclick={saveWeeklyDigest}
								class="fs-btn-ghost min-h-10"
							>
								Save schedule
							</ActionButton>
						</div>
					</div>
					<StatusBanner
						message={digestStatus?.text}
						tone={digestStatus?.isError ? 'error' : 'success'}
						class="mt-2.5"
					/>
				</div>
			</div>
		</div>

		<!-- Panel 3: Pills & Embeds -->
		<div
			id="settings-panel-embeds"
			role="tabpanel"
			aria-labelledby="settings-tab-embeds"
			tabindex="0"
			hidden={activeTab !== 'embeds'}
			class="space-y-6 p-5 sm:p-6"
		>
			<div>
				<h2 class="fs-h2">Enable listening pills on supported clients</h2>
				<p class="fs-meta mt-1 max-w-[65ch] [text-wrap:pretty] text-[var(--fs-muted)]">
					Add this link to one of your Mastodon profile metadata fields. Your FediScrobble page
					includes a verified profile link back to Mastodon, so supported clients automatically
					display your live &amp; post-time listening pills.
				</p>
				<details
					class="fs-meta mt-3 max-w-xl rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/40 px-3.5 py-2.5 text-[var(--fs-muted)]"
				>
					<summary
						class="cursor-pointer font-medium text-[var(--fs-ink)] select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fs-accent)]"
					>
						Technical details
					</summary>
					<p class="mt-2 [text-wrap:pretty]">
						Your FediScrobble profile page emits a matching
						<code class="font-mono text-[var(--fs-ink)]">rel=&quot;me&quot;</code> back-link to your Mastodon
						profile URL for automatic link verification.
					</p>
				</details>
				<div
					class="mt-4 flex max-w-xl items-center justify-between gap-2.5 rounded-xl border border-[var(--fs-line)] bg-[#090c11] px-3.5 py-2.5"
				>
					<code class="fs-meta min-w-0 font-mono [overflow-wrap:anywhere] text-[var(--fs-accent)]">
						{shortProfileUrl}
					</code>
					<CopyButton
						text={shortProfileUrl}
						label="Copy link"
						copiedLabel="Copied!"
						successAnnouncement="Copied profile link"
						class="fs-btn-ghost min-h-8 shrink-0 px-3 py-1 text-xs"
					/>
				</div>

				<div class="mt-6">
					<h3 class="fs-meta font-semibold text-[var(--fs-muted)]">Supported clients</h3>
					<ul class="mt-2.5 grid gap-3 sm:grid-cols-2">
						<li>
							<a
								href="https://solarium.social"
								target="_blank"
								rel="noopener noreferrer"
								class="group flex items-center justify-between gap-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/55 px-4 py-3 transition-colors hover:border-[var(--fs-accent)]/60 hover:bg-[var(--fs-surface-raised)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">Solarium</span>
									<span class="fs-meta mt-0.5 block text-[var(--fs-muted)]">
										Web client · solarium.social
									</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)] transition-transform group-hover:translate-x-0.5"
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
								class="group flex items-center justify-between gap-3 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/55 px-4 py-3 transition-colors hover:border-[var(--fs-accent)]/60 hover:bg-[var(--fs-surface-raised)]"
							>
								<span class="min-w-0">
									<span class="fs-body block font-semibold text-[var(--fs-ink)]">Mammut</span>
									<span class="fs-meta mt-0.5 block text-[var(--fs-muted)]">
										Android client · GitHub
									</span>
								</span>
								<span
									class="fs-meta shrink-0 font-medium text-[var(--fs-accent)] transition-transform group-hover:translate-x-0.5"
									aria-hidden="true"
								>
									↗
								</span>
							</a>
						</li>
					</ul>
					<p class="fs-meta mt-3 text-[var(--fs-muted)]">
						Building a Fediverse client?
						<a href={resolve('/developers')} class="fs-link">
							View the client SDK &amp; integration guide <span aria-hidden="true">→</span>
						</a>
					</p>
				</div>
			</div>

			<div class="border-t border-[var(--fs-line)] pt-6">
				<h3 class="fs-body font-semibold text-[var(--fs-ink)]">
					Live SVG badge &amp; public CORS endpoints
				</h3>
				<div class="mt-3">
					<img
						src={`/api/v1/actors/${encodeURIComponent(data.account.username)}/badge.svg`}
						alt={`Live listening badge for ${data.account.handle}`}
						height="32"
						class="h-8"
					/>
				</div>
				<dl class="fs-meta mt-4 grid gap-3 sm:grid-cols-2">
					<div class="rounded-xl border border-[var(--fs-line)] bg-[#090c11]/70 p-3.5">
						<dt class="text-xs font-medium text-[var(--fs-muted)]">Badge SVG</dt>
						<dd class="mt-1 font-mono [overflow-wrap:anywhere] text-[var(--fs-ink)] select-all">
							{badgeImageUrl}
						</dd>
					</div>
					<div class="rounded-xl border border-[var(--fs-line)] bg-[#090c11]/70 p-3.5">
						<dt class="text-xs font-medium text-[var(--fs-muted)]">Now playing JSON</dt>
						<dd class="mt-1 font-mono [overflow-wrap:anywhere] text-[var(--fs-ink)] select-all">
							{nowPlayingApiUrl}
						</dd>
					</div>
					<div class="rounded-xl border border-[var(--fs-line)] bg-[#090c11]/70 p-3.5">
						<dt class="text-xs font-medium text-[var(--fs-muted)]">Post-time lookup JSON</dt>
						<dd class="mt-1 font-mono [overflow-wrap:anywhere] text-[var(--fs-ink)] select-all">
							{postTimeApiUrl}
						</dd>
					</div>
					<div class="rounded-xl border border-[var(--fs-line)] bg-[#090c11]/70 p-3.5">
						<dt class="text-xs font-medium text-[var(--fs-muted)]">Web component snippet</dt>
						<dd class="mt-1 font-mono [overflow-wrap:anywhere] text-[var(--fs-ink)] select-all">
							{pillSnippet}
						</dd>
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
			class="grid grid-cols-1 gap-6 p-5 sm:gap-8 sm:p-6 md:grid-cols-2"
		>
			<HistoryImporter
				defaultVisibility={data.account.defaultVisibility as 'public' | 'unlisted' | 'followers'}
				onImportComplete={async () => {
					await invalidateAll();
				}}
			/>

			<div class="border-t border-[var(--fs-line)] pt-6 md:border-t-0 md:border-l md:pt-0 md:pl-8">
				<DataExportPanel totalScrobbles={data.account.totalScrobbles} />
			</div>
		</div>

		<!-- Panel 5: Streaming Sync -->
		<div
			id="settings-panel-streaming"
			role="tabpanel"
			aria-labelledby="settings-tab-streaming"
			tabindex="0"
			hidden={activeTab !== 'streaming'}
			class="p-5 sm:p-6"
		>
			<StreamingSyncPanel
				mirrors={data.streamingMirrors}
				config={data.streamingConfig}
				onConfirmDisconnect={openConfirm}
			/>
		</div>

		<!-- Panel 6: Bridges & Migration -->
		<div
			id="settings-panel-bridges"
			role="tabpanel"
			aria-labelledby="settings-tab-bridges"
			tabindex="0"
			hidden={activeTab !== 'bridges'}
			class="grid grid-cols-1 gap-6 p-5 sm:gap-8 sm:p-6 md:grid-cols-2"
		>
			<div class="min-w-0 space-y-5">
				<div>
					<h2 class="fs-h2">Bluesky &amp; teal.fm bridge</h2>
					<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
						Two-way sync between your Bluesky / teal.fm listening history and FediScrobble. Only
						<strong class="text-[var(--fs-ink)]">public</strong> plays are ever mirrored outbound.
					</p>
				</div>

				{#if atNeedsOAuthUpgrade}
					<div
						class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/60 p-3.5"
					>
						<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
							<p class="fs-meta leading-relaxed text-[var(--fs-ink)]">
								<span class="font-medium text-[var(--fs-accent)]">Upgrade to ATProto OAuth</span>
								— Replace your manual App Password with a scoped one-click Bluesky sign-in limited to
								play records.
							</p>
							<ActionButton
								type="button"
								pending={atPendingAction === 'oauth'}
								pendingLabel="Redirecting…"
								disabled={atBusy}
								onclick={() => startAtProtoOAuth(data.atprotoMirror?.handle)}
								class="fs-btn-primary min-h-9 shrink-0 px-3.5 text-[0.8125rem]"
							>
								Upgrade to OAuth
							</ActionButton>
						</div>
					</div>
				{:else if !data.atprotoOAuthEnabled}
					<div
						class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/50 p-3.5"
					>
						<p class="fs-meta leading-relaxed text-[var(--fs-muted)]">
							<strong class="font-medium text-[var(--fs-ink)]">
								ATProto OAuth unavailable on HTTP
							</strong>
							— One-click Bluesky OAuth requires a public
							<code class="font-mono text-[var(--fs-ink)]">https://</code> origin. Use the App Password
							fallback below on local or non-HTTPS servers.
						</p>
					</div>
				{/if}

				<div class="space-y-4">
					<FormField
						id="atproto-handle"
						label="Bluesky handle"
						describedBy={atBridgeErrorIds}
						invalid={atBridgeInvalid}
					>
						{#snippet children({ describedby, invalid })}
							<input
								id="atproto-handle"
								type="text"
								bind:value={atHandle}
								required
								aria-describedby={describedby}
								aria-invalid={invalid}
								placeholder="you.bsky.social"
								class="fs-input w-full"
							/>
						{/snippet}
					</FormField>

					<div class="space-y-2">
						<div class="flex flex-wrap items-center gap-2.5">
							<ActionButton
								type="button"
								pending={atPendingAction === 'oauth'}
								pendingLabel="Connecting…"
								disabled={atBusy || !data.atprotoOAuthEnabled}
								onclick={() => startAtProtoOAuth()}
								class="fs-btn-primary min-h-10 text-[0.875rem]"
							>
								{atIsOAuthConnected ? 'Reconnect with Bluesky' : 'Connect with Bluesky'}
							</ActionButton>
							{#if data.atprotoMirror}
								<ActionButton
									type="button"
									pending={atPendingAction === 'sync'}
									pendingLabel="Syncing…"
									disabled={atBusy}
									onclick={syncAtProtoNow}
									class="fs-btn-ghost min-h-10"
								>
									Sync now
								</ActionButton>
								<ActionButton
									type="button"
									pending={atPendingAction === 'disconnect'}
									pendingLabel="Disconnecting…"
									disabled={atBusy}
									onclick={confirmDisconnectAtProto}
									class="fs-btn-danger-ghost min-h-10 px-3 text-[0.8125rem]"
								>
									Disconnect
								</ActionButton>
							{/if}
						</div>
						<p class="text-xs text-[var(--fs-muted)]">
							Requests play-only permissions (fm.teal.feed.play) with automatic token refresh.
						</p>
					</div>

					<div class="fs-meta flex flex-wrap gap-x-5 gap-y-2 pt-0.5 text-[var(--fs-ink)]">
						<label class="flex cursor-pointer items-center gap-2">
							<input
								type="checkbox"
								bind:checked={atSyncInbound}
								onchange={() => {
									if (data.atprotoMirror) void saveAtProtoPreferences();
								}}
								disabled={atBusy}
								class="h-4 w-4 shrink-0 cursor-pointer accent-[var(--fs-accent)]"
							/>
							Pull inbound plays
						</label>
						<label class="flex cursor-pointer items-center gap-2">
							<input
								type="checkbox"
								bind:checked={atSyncOutbound}
								onchange={() => {
									if (data.atprotoMirror) void saveAtProtoPreferences();
								}}
								disabled={atBusy}
								class="h-4 w-4 shrink-0 cursor-pointer accent-[var(--fs-accent)]"
							/>
							Mirror public plays outbound
						</label>
					</div>
				</div>

				{#if data.atprotoMirror?.lastError}
					<p id="atproto-last-error" role="alert" class="fs-meta text-[var(--fs-danger)]">
						Last error: {data.atprotoMirror.lastError}
					</p>
				{/if}
				<StatusBanner
					id="atproto-bridge-status"
					message={atStatus?.text}
					tone={atStatus?.isError ? 'error' : 'success'}
				/>

				<div class="border-t border-[var(--fs-line)] pt-2">
					<button
						type="button"
						id="atproto-app-password-toggle"
						aria-expanded={showAppPasswordFallback}
						aria-controls="atproto-app-password-panel"
						onclick={() => {
							showAppPasswordFallback = !showAppPasswordFallback;
						}}
						class="fs-meta flex w-full cursor-pointer items-center justify-between py-2 text-left font-medium text-[var(--fs-muted)] transition-colors hover:text-[var(--fs-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fs-accent)]"
					>
						<span>Advanced: App Password fallback (for non-HTTPS servers)</span>
						<svg
							aria-hidden="true"
							viewBox="0 0 20 20"
							fill="currentColor"
							class="h-4 w-4 shrink-0 transition-transform duration-150 {showAppPasswordFallback
								? 'rotate-90'
								: ''}"
						>
							<path
								fill-rule="evenodd"
								d="M7.21 14.77a.75.75 0 0 1 .02-1.06L11.168 10 7.23 6.29a.75.75 0 1 1 1.04-1.08l4.5 4.25a.75.75 0 0 1 0 1.08l-4.5 4.25a.75.75 0 0 1-1.06-.02Z"
								clip-rule="evenodd"
							/>
						</svg>
					</button>
					{#if showAppPasswordFallback}
						<form
							id="atproto-app-password-panel"
							onsubmit={saveAtProtoBridge}
							class="space-y-3 pt-2 pb-1"
						>
							<FormField
								id="atproto-app-password"
								label="Bluesky App Password"
								describedBy={atBridgeErrorIds}
								invalid={atBridgeInvalid}
							>
								{#snippet children({ describedby, invalid })}
									<input
										id="atproto-app-password"
										type="password"
										bind:value={atAppPassword}
										aria-describedby={describedby}
										aria-invalid={invalid}
										placeholder={data.atprotoMirror?.hasAppPassword
											? 'App password saved (leave blank to keep)'
											: 'xxxx-xxxx-xxxx-xxxx'}
										class="fs-input w-full"
									/>
								{/snippet}
							</FormField>
							<div class="flex flex-wrap items-center gap-2.5">
								<ActionButton
									type="submit"
									pending={atPendingAction === 'save'}
									pendingLabel="Saving…"
									disabled={atBusy}
									class={data.atprotoOAuthEnabled
										? 'fs-btn-ghost min-h-9 text-[0.8125rem]'
										: 'fs-btn-primary min-h-10 text-[0.875rem]'}
								>
									Save with App Password
								</ActionButton>
							</div>
						</form>
					{/if}
				</div>

				<details
					class="fs-meta rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/40 px-3.5 py-2.5 text-[var(--fs-muted)]"
				>
					<summary
						class="cursor-pointer font-medium text-[var(--fs-ink)] select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fs-accent)]"
					>
						Technical details
					</summary>
					<div class="mt-2 space-y-1.5 [text-wrap:pretty]">
						<p>
							Reads and writes <code class="font-mono text-[var(--fs-ink)]">fm.teal.feed.play</code>
							and <code class="font-mono text-[var(--fs-ink)]">fm.teal.alpha.feed.play</code> records
							on your ATProto PDS.
						</p>
						<p>
							The handle field also accepts a DID such as
							<code class="font-mono text-[var(--fs-ink)]">did:plc:...</code>.
						</p>
					</div>
				</details>
			</div>

			<div
				class="space-y-5 border-t border-[var(--fs-line)] pt-6 md:border-t-0 md:border-l md:pt-0 md:pl-8"
			>
				<div>
					<h2 class="fs-h2">Account migration</h2>
					<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
						Link an older profile as an alias or transfer your followers to a new Fediverse account.
					</p>
					<FormField
						id="aka-uris"
						label="Previous account links (one URL per line)"
						describedBy={migrationHasError ? 'migration-status' : undefined}
						invalid={migrationHasError}
						class="mt-3"
					>
						{#snippet children({ describedby, invalid })}
							<textarea
								id="aka-uris"
								rows={2}
								bind:value={akaInput}
								aria-describedby={describedby}
								aria-invalid={invalid}
								placeholder="https://old.scrobble.example/users/you"
								class="fs-input w-full"></textarea>
						{/snippet}
					</FormField>
					<ActionButton
						type="button"
						pending={migrationPendingAction === 'aka'}
						pendingLabel="Saving…"
						disabled={migrationBusy}
						onclick={saveAlsoKnownAs}
						class="fs-btn-ghost mt-2.5 min-h-9"
					>
						Save aliases
					</ActionButton>
				</div>

				<div class="border-t border-[var(--fs-line)] pt-5">
					<FormField
						id="move-target"
						label="New account URL"
						describedBy={migrationHasError ? 'migration-status' : undefined}
						invalid={migrationHasError}
					>
						{#snippet children({ describedby, invalid })}
							<div class="flex gap-2">
								<input
									id="move-target"
									type="url"
									bind:value={moveTargetInput}
									aria-describedby={describedby}
									aria-invalid={invalid}
									placeholder="https://new.scrobble.example/users/you"
									class="fs-input flex-1"
								/>
								<ActionButton
									type="button"
									pending={migrationPendingAction === 'move'}
									pendingLabel="Moving…"
									disabled={migrationBusy || !moveTargetInput.trim()}
									onclick={confirmAccountMove}
									class="fs-btn-ghost shrink-0 text-[var(--fs-gold)]"
								>
									Move
								</ActionButton>
							</div>
						{/snippet}
					</FormField>
					{#if data.account.movedToUri}
						<ActionButton
							type="button"
							pending={migrationPendingAction === 'cancel'}
							pendingLabel="Canceling…"
							disabled={migrationBusy}
							onclick={cancelMove}
							class="fs-btn-danger-ghost mt-2.5"
						>
							Cancel move redirect
						</ActionButton>
					{/if}
					<StatusBanner
						id="migration-status"
						message={migrationStatus?.text}
						tone={migrationStatus?.isError ? 'error' : 'success'}
						class="mt-2"
					/>
				</div>

				<details
					class="fs-meta rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/40 px-3.5 py-2.5 text-[var(--fs-muted)]"
				>
					<summary
						class="cursor-pointer font-medium text-[var(--fs-ink)] select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fs-accent)]"
					>
						Technical details
					</summary>
					<div class="mt-2 space-y-2 [text-wrap:pretty]">
						<p>
							Previous account links populate
							<code class="font-mono text-[var(--fs-ink)]">alsoKnownAs</code> on your actor
							document. Moving followers broadcasts an
							<code class="font-mono text-[var(--fs-ink)]">ActivityPub Move</code> activity and sets
							<code class="font-mono text-[var(--fs-ink)]">movedTo</code> until canceled.
						</p>
						<p>
							Legacy <code class="font-mono text-[var(--fs-ink)]">Audioscrobbler 2.0</code>
							endpoint:
							<code class="font-mono [overflow-wrap:anywhere] text-[var(--fs-ink)]">
								{data.publicOrigin}/2.0/
							</code>
						</p>
					</div>
				</details>
			</div>
		</div>

		<!-- Panel 7: Rules & hygiene -->
		<div
			role="tabpanel"
			aria-labelledby="settings-tab-rules"
			id="settings-panel-rules"
			tabindex="0"
			hidden={activeTab !== 'rules'}
			class="space-y-6 p-5 sm:space-y-7 sm:p-6"
		>
			<section class="flex flex-wrap items-center justify-between gap-4">
				<div class="max-w-xl">
					<h2 class="fs-h2">Duplicate cleanup</h2>
					<p class="fs-meta mt-1 text-[var(--fs-muted)]">
						Scan your listening history for overlapping plays from imports or multiple clients,
						merge missing metadata into the richest copy, and remove extras in batches.
					</p>
				</div>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={`${resolve('/duplicates')}?from=settings`}
					class="fs-btn-primary shrink-0 !text-sm"
				>
					Scan for duplicates
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</section>

			<EditRulesPanel applyEditRulesOnImport={data.applyEditRulesOnImport} />
		</div>
	</div>

	<ConfirmDialog
		open={confirmAction !== null}
		title={confirmAction?.title ?? ''}
		body={confirmAction?.body ?? ''}
		confirmLabel={confirmAction?.confirmLabel ?? 'Confirm'}
		oncancel={closeConfirm}
		onconfirm={runConfirmedAction}
	/>
</main>
