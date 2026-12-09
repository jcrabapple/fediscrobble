<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let showPinFeatured = $state(false);
	let featType = $state<'album' | 'track' | 'artist'>('album');
	let featTitle = $state('');
	let featSubtitle = $state('');
	let featSaving = $state(false);

	let sharingKey = $state<string | null>(null);
	let shareStatus = $state<string | null>(null);
	let alsoPostMastodon = $state(false);

	let studioTab = $state<'collage' | 'embeds' | 'portability' | 'bridges'>('collage');
	let copiedKey = $state<string | null>(null);

	let collageSize = $state<3 | 4 | 5>(3);
	let collageLabels = $state(true);
	let postingCollage = $state(false);
	let collageMsg = $state<string | null>(null);

	let digestEnabled = $state(false);
	let digestSize = $state<3 | 4 | 5>(3);
	let digestMastodon = $state(false);
	let digestSaving = $state(false);
	let digestMsg = $state<string | null>(null);

	let importMode = $state<'csv' | 'api'>('csv');
	let lastfmFile = $state<File | null>(null);
	let lastfmUsername = $state('');
	let lastfmApiKey = $state('');
	let importing = $state(false);
	let importMsg = $state<string | null>(null);

	let rotArtist = $state('');
	let rotAlbum = $state('');
	let rotNote = $state('');
	let rotSaving = $state(false);
	let rotMsg = $state<string | null>(null);

	let atHandle = $state('');
	let atAppPassword = $state('');
	let atSyncOutbound = $state(false);
	let atSyncInbound = $state(true);
	let atSaving = $state(false);
	let atMsg = $state<string | null>(null);

	let akaInput = $state('');
	let moveTargetInput = $state('');
	let migrationSaving = $state(false);
	let migrationMsg = $state<string | null>(null);

	$effect(() => {
		if (data.weeklyDigest) {
			digestEnabled = data.weeklyDigest.enabled;
			digestSize = data.weeklyDigest.size;
			digestMastodon = data.weeklyDigest.postToMastodon;
		}
		if (data.atprotoMirror) {
			atHandle = data.atprotoMirror.handle;
			atSyncOutbound = data.atprotoMirror.syncOutbound;
			atSyncInbound = data.atprotoMirror.syncInbound;
		}
		if (data.alsoKnownAs) {
			akaInput = data.alsoKnownAs.join('\n');
		}
	});

	let shortProfileUrl = $derived(
		`${data.publicOrigin}/@${encodeURIComponent(data.profile.username)}`
	);
	let collageImageUrl = $derived(
		`/api/v1/actors/${encodeURIComponent(data.profile.username)}/collage.png?size=${collageSize}&period=${data.period}&labels=${collageLabels ? '1' : '0'}`
	);
	let badgeImageUrl = $derived(
		`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.profile.username)}/badge.svg`
	);
	let nowPlayingApiUrl = $derived(
		`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.profile.username)}/now-playing`
	);
	let postTimeApiUrl = $derived(
		`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.profile.username)}/at?ts=2026-12-08T17:15:00Z`
	);
	let pillSnippet = $derived(
		`<fediscrobble-pill origin="${data.publicOrigin}" handle="${data.profile.username}"></fediscrobble-pill>`
	);

	let maxTopArtistPlays = $derived(Math.max(1, data.stats.topArtists[0]?.playCount ?? 1));

	function formatTimeAgo(dateVal: Date | string): string {
		const date = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
		const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
		if (diffSec < 60) return 'just now';
		if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
		if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
		return `${Math.floor(diffSec / 86400)}d ago`;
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

	const ownerStudioTabs = [
		{ id: 'collage', label: 'Collage & digest' },
		{ id: 'embeds', label: 'Mastodon pill & embeds' },
		{ id: 'portability', label: 'Import & export' },
		{ id: 'bridges', label: 'Bridges & migration' }
	] as const;

	function handleStudioTabKeydown(e: KeyboardEvent, index: number) {
		if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
		e.preventDefault();
		const dir = e.key === 'ArrowRight' ? 1 : -1;
		const nextIndex = (index + dir + ownerStudioTabs.length) % ownerStudioTabs.length;
		const next = ownerStudioTabs[nextIndex];
		studioTab = next.id;
		document.getElementById(`studio-tab-${next.id}`)?.focus();
	}

	function openFeaturedEditor() {
		featType = data.featured?.type ?? 'album';
		featTitle = data.featured?.title ?? '';
		featSubtitle = data.featured?.subtitle ?? '';
		showPinFeatured = true;
	}

	async function saveFeatured(clear = false) {
		featSaving = true;
		try {
			await fetch('/api/settings/featured', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					featured: clear
						? null
						: {
								type: featType,
								title: featTitle,
								subtitle: featSubtitle
							}
				})
			});
			showPinFeatured = false;
			await invalidateAll();
		} finally {
			featSaving = false;
		}
	}

	let syncingProfile = $state(false);

	async function syncMastodonProfile() {
		syncingProfile = true;
		shareStatus = null;
		try {
			const res = await fetch('/api/settings/sync-profile', { method: 'POST' });
			if (!res.ok) {
				shareStatus = 'Could not sync profile from Mastodon right now.';
				return;
			}
			await invalidateAll();
			shareStatus = 'Profile synced from Mastodon.';
		} catch {
			shareStatus = 'Network error while syncing profile from Mastodon.';
		} finally {
			syncingProfile = false;
		}
	}

	async function shareSpin(opts: { scrobbleId?: string; useNowPlaying?: boolean; key: string }) {
		sharingKey = opts.key;
		shareStatus = null;
		try {
			const res = await fetch('/api/share-spin', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					scrobbleId: opts.scrobbleId,
					useNowPlaying: opts.useNowPlaying,
					postToMastodon: alsoPostMastodon
				})
			});
			if (!res.ok) {
				shareStatus = `Share failed (${res.status})`;
				return;
			}
			const body = (await res.json()) as { mastodonUrl?: string | null };
			shareStatus = body.mastodonUrl
				? `Shared spin to Fediverse and ${data.profile.instanceDomain}.`
				: 'Shared spin to ActivityPub followers.';
		} catch (err) {
			shareStatus = err instanceof Error ? err.message : 'Share error';
		} finally {
			sharingKey = null;
		}
	}

	async function postCollage() {
		postingCollage = true;
		collageMsg = null;
		try {
			const res = await fetch('/api/collage/post', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					size: collageSize,
					period: data.period,
					showLabels: collageLabels,
					postToMastodon: alsoPostMastodon
				})
			});
			const body = (await res.json()) as {
				mastodonUrl?: string | null;
				albumCount?: number;
				message?: string;
			};
			if (!res.ok) {
				collageMsg = body.message || `Collage post failed (${res.status})`;
				return;
			}
			collageMsg = body.mastodonUrl
				? `Published ${collageSize}x${collageSize} collage (${body.albumCount} albums) to Fediverse and ${data.profile.instanceDomain}.`
				: `Published ${collageSize}x${collageSize} collage (${body.albumCount} albums) to ActivityPub followers.`;
		} catch (err) {
			collageMsg = err instanceof Error ? err.message : 'Collage publish error';
		} finally {
			postingCollage = false;
		}
	}

	async function saveWeeklyDigest() {
		digestSaving = true;
		digestMsg = null;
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
			if (!res.ok) {
				digestMsg = `Save failed (${res.status})`;
				return;
			}
			digestMsg = digestEnabled
				? `Weekly ${digestSize}x${digestSize} digest enabled (Sundays 18:00 UTC).`
				: 'Weekly auto-digest paused.';
			await invalidateAll();
		} catch (err) {
			digestMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			digestSaving = false;
		}
	}

	async function runLastFmImport(e: SubmitEvent) {
		e.preventDefault();
		importing = true;
		importMsg = null;
		try {
			let res: Response;
			if (importMode === 'csv') {
				if (!lastfmFile) {
					importMsg = 'Choose a Last.fm CSV file first.';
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
			const body = (await res.json()) as {
				imported?: number;
				duplicates?: number;
				parsed?: number;
				message?: string;
			};
			if (!res.ok) {
				importMsg = body.message || `Import failed (${res.status})`;
				return;
			}
			importMsg = `Imported ${body.imported} scrobbles (${body.duplicates} duplicates skipped out of ${body.parsed}).`;
			lastfmFile = null;
			await invalidateAll();
		} catch (err) {
			importMsg = err instanceof Error ? err.message : 'Import error';
		} finally {
			importing = false;
		}
	}

	async function addToRotation(e: SubmitEvent) {
		e.preventDefault();
		if (!rotArtist.trim() || !rotAlbum.trim()) return;
		rotSaving = true;
		rotMsg = null;
		try {
			const res = await fetch('/api/rotation', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					artistName: rotArtist.trim(),
					albumName: rotAlbum.trim(),
					note: rotNote.trim()
				})
			});
			const body = (await res.json()) as { message?: string };
			if (!res.ok) {
				rotMsg = body.message || `Add failed (${res.status})`;
				return;
			}
			rotArtist = '';
			rotAlbum = '';
			rotNote = '';
			await invalidateAll();
		} catch (err) {
			rotMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			rotSaving = false;
		}
	}

	async function removeFromRotation(id: string) {
		await fetch('/api/rotation', {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id })
		});
		await invalidateAll();
	}

	async function saveAtProtoBridge(e: SubmitEvent) {
		e.preventDefault();
		atSaving = true;
		atMsg = null;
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
			const body = (await res.json()) as { mirror?: { handle: string }; message?: string };
			if (!res.ok) {
				atMsg = body.message || `Save failed (${res.status})`;
				return;
			}
			atAppPassword = '';
			atMsg = `Connected ATProto bridge for ${body.mirror?.handle ?? atHandle}.`;
			await invalidateAll();
		} catch (err) {
			atMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			atSaving = false;
		}
	}

	async function syncAtProtoNow() {
		atSaving = true;
		atMsg = null;
		try {
			const res = await fetch('/api/mirrors/atproto/sync', { method: 'POST' });
			const body = (await res.json()) as {
				imported?: number;
				duplicates?: number;
				message?: string;
			};
			if (!res.ok) {
				atMsg = body.message || `Sync failed (${res.status})`;
				return;
			}
			atMsg = `Synced ATProto plays: ${body.imported ?? 0} imported (${body.duplicates ?? 0} already present).`;
			await invalidateAll();
		} catch (err) {
			atMsg = err instanceof Error ? err.message : 'Sync error';
		} finally {
			atSaving = false;
		}
	}

	async function disconnectAtProto() {
		atSaving = true;
		try {
			await fetch('/api/mirrors/atproto', { method: 'DELETE' });
			atHandle = '';
			atAppPassword = '';
			atMsg = 'Disconnected ATProto bridge.';
			await invalidateAll();
		} finally {
			atSaving = false;
		}
	}

	async function saveAlsoKnownAs() {
		migrationSaving = true;
		migrationMsg = null;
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
			const body = (await res.json()) as { message?: string };
			if (!res.ok) {
				migrationMsg = body.message || `Save failed (${res.status})`;
				return;
			}
			migrationMsg = 'Saved alsoKnownAs aliases on your ActivityPub actor.';
			await invalidateAll();
		} finally {
			migrationSaving = false;
		}
	}

	async function triggerAccountMove() {
		if (!moveTargetInput.trim()) return;
		migrationSaving = true;
		migrationMsg = null;
		try {
			const res = await fetch('/api/settings/migration', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'move', targetUri: moveTargetInput.trim() })
			});
			const body = (await res.json()) as { movedToUri?: string; message?: string };
			if (!res.ok) {
				migrationMsg = body.message || `Move failed (${res.status})`;
				return;
			}
			migrationMsg = `Broadcasted ActivityPub Move to ${body.movedToUri}.`;
			moveTargetInput = '';
			await invalidateAll();
		} finally {
			migrationSaving = false;
		}
	}

	async function cancelMove() {
		migrationSaving = true;
		try {
			await fetch('/api/settings/migration', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'cancel_move' })
			});
			migrationMsg = 'Cleared movedTo redirect.';
			await invalidateAll();
		} finally {
			migrationSaving = false;
		}
	}
</script>

<svelte:head>
	<title>{data.profile.displayName || data.profile.username} · FediScrobble</title>
	<link rel="alternate" type="application/activity+json" href={data.profile.uri} />
	<link rel="me" href={data.profile.mastodonActorUri} />
	<meta property="og:type" content="profile" />
	<meta
		property="og:title"
		content={`${data.profile.displayName} (${data.profile.handle}) · FediScrobble`}
	/>
	<meta
		property="og:description"
		content={`${data.stats.totalScrobbles} scrobbles on FediScrobble, federated across ActivityPub.`}
	/>
	<meta
		property="og:url"
		content={`${data.publicOrigin}/users/${encodeURIComponent(data.profile.username)}`}
	/>
	<meta
		property="og:image"
		content={`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.profile.username)}/collage.png?size=3&period=7d`}
	/>
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	{#if shareStatus}
		<div
			role="status"
			class="fs-meta mb-5 rounded-xl border border-[var(--fs-accent)]/40 bg-[var(--fs-surface)] px-4 py-3 text-[var(--fs-accent)]"
		>
			{shareStatus}
		</div>
	{/if}

	<!-- Listener Profile Header -->
	<section class="fs-panel-warm p-6 sm:p-8">
		{#if data.profile.movedToUri && /^https?:\/\//i.test(data.profile.movedToUri)}
			<div class="fs-meta mb-5 border-b border-[var(--fs-line)] pb-4 text-[var(--fs-gold)]">
				This listener migrated via ActivityPub <code>Move</code> to
				<a href={data.profile.movedToUri} rel="external noopener noreferrer" class="underline">
					{data.profile.movedToUri}
				</a>.
			</div>
		{/if}

		<div class="flex flex-wrap items-start justify-between gap-6">
			<div class="flex items-start gap-4 sm:gap-5">
				{#if data.profile.avatarUrl}
					<img
						src={data.profile.avatarUrl}
						alt={data.profile.displayName}
						class="h-16 w-16 shrink-0 rounded-full object-cover ring-2 ring-[var(--fs-accent)]/40 sm:h-20 sm:w-20"
					/>
				{:else}
					<div
						class="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/20 text-2xl font-bold text-[var(--fs-accent)] sm:h-20 sm:w-20"
					>
						{data.profile.username.slice(0, 1).toUpperCase()}
					</div>
				{/if}

				<div class="min-w-0">
					<h1 class="fs-display">{data.profile.displayName || data.profile.username}</h1>
					<p class="fs-body mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
						<span class="font-medium text-[var(--fs-accent)]">{data.profile.handle}</span>
						{#if /^https?:\/\//i.test(data.profile.mastodonActorUri)}
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={data.profile.mastodonActorUri}
								target="_blank"
								rel="me noopener noreferrer"
								class="fs-meta text-[var(--fs-muted)] underline decoration-[var(--fs-control-border)] underline-offset-4 hover:text-[var(--fs-ink)]"
							>
								Fediverse profile on {data.profile.instanceDomain}
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{/if}
					</p>
					{#if data.profile.summary}
						<p class="fs-meta mt-2 max-w-[62ch] text-[var(--fs-muted)]">{data.profile.summary}</p>
					{/if}
				</div>
			</div>

			<div class="flex flex-col items-start sm:items-end">
				<p class="fs-tabular text-3xl font-bold tracking-tight text-[var(--fs-ink)]">
					{data.stats.totalScrobbles.toLocaleString()}
				</p>
				<p class="fs-meta text-[var(--fs-muted)]">total spins</p>
				{#if data.isOwner}
					<div class="mt-3 flex flex-wrap items-center justify-start gap-2 sm:justify-end">
						<button
							type="button"
							onclick={openFeaturedEditor}
							class="fs-btn-ghost !px-2.5 !py-1 !text-xs"
						>
							{data.featured ? 'Edit featured pick' : 'Pin featured pick'}
						</button>
						<button
							type="button"
							disabled={syncingProfile}
							onclick={syncMastodonProfile}
							class="fs-btn-ghost !px-2.5 !py-1 !text-xs"
						>
							{syncingProfile ? 'Syncing…' : 'Sync from Mastodon'}
						</button>
					</div>
				{/if}
			</div>
		</div>

		{#if data.featured}
			<div class="mt-5 border-t border-[var(--fs-line)] pt-4">
				<p class="fs-meta font-medium text-[var(--fs-muted)]">
					Pinned {data.featured.type}:
					<strong class="font-semibold text-[var(--fs-ink)]">{data.featured.title}</strong>
					{#if data.featured.subtitle}
						<span> · {data.featured.subtitle}</span>
					{/if}
				</p>
			</div>
		{/if}

		{#if showPinFeatured && data.isOwner}
			<div class="mt-5 border-t border-[var(--fs-line)] pt-5">
				<div class="grid gap-3 sm:grid-cols-12">
					<select bind:value={featType} aria-label="Featured type" class="fs-input sm:col-span-2">
						<option value="album">Album</option>
						<option value="track">Track</option>
						<option value="artist">Artist</option>
					</select>
					<input
						type="text"
						bind:value={featTitle}
						placeholder="Title (e.g. Even In Arcadia)"
						class="fs-input sm:col-span-5"
					/>
					<input
						type="text"
						bind:value={featSubtitle}
						placeholder="Artist or note (e.g. Sleep Token)"
						class="fs-input sm:col-span-5"
					/>
				</div>
				<div class="mt-3 flex flex-wrap gap-2.5">
					<button
						type="button"
						disabled={featSaving || !featTitle.trim()}
						onclick={() => saveFeatured(false)}
						class="fs-btn-primary"
					>
						Save featured pick
					</button>
					{#if data.featured}
						<button
							type="button"
							disabled={featSaving}
							onclick={() => saveFeatured(true)}
							class="fs-btn-ghost text-[var(--fs-danger)]"
						>
							Clear pick
						</button>
					{/if}
					<button
						type="button"
						onclick={() => {
							showPinFeatured = false;
						}}
						class="fs-btn-ghost"
					>
						Cancel
					</button>
				</div>
			</div>
		{/if}

		{#if data.stats.nowPlaying}
			<div
				class="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--fs-line)] pt-5"
			>
				<div class="flex min-w-0 items-center gap-4">
					<AlbumArt
						src={data.stats.nowPlaying.coverUrl}
						alt={data.stats.nowPlaying.albumName || data.stats.nowPlaying.trackName}
						seed={`${data.stats.nowPlaying.artistName}:${data.stats.nowPlaying.albumName || data.stats.nowPlaying.trackName}`}
						sizeClass="h-14 w-14"
						spinning={true}
					/>
					<div class="min-w-0">
						<div class="fs-meta flex items-center gap-2 font-semibold text-[var(--fs-warm)]">
							<span class="inline-flex items-end gap-0.5" aria-hidden="true">
								<span class="fs-eq-bar"></span>
								<span class="fs-eq-bar"></span>
								<span class="fs-eq-bar"></span>
							</span>
							<span>Spinning right now</span>
						</div>
						<p class="fs-body mt-0.5 truncate font-semibold text-[var(--fs-ink)]">
							{data.stats.nowPlaying.trackName}
						</p>
						<p class="fs-meta truncate text-[var(--fs-muted)]">
							{data.stats.nowPlaying.artistName}
							{#if data.stats.nowPlaying.albumName}
								<span> · {data.stats.nowPlaying.albumName}</span>
							{/if}
						</p>
					</div>
				</div>

				{#if data.isOwner}
					<button
						type="button"
						disabled={sharingKey === 'now'}
						onclick={() => shareSpin({ useNowPlaying: true, key: 'now' })}
						class="fs-btn-primary shrink-0"
					>
						{sharingKey === 'now' ? 'Sharing...' : 'Share spin'}
					</button>
				{/if}
			</div>
		{/if}

		{#if data.tasteWithViewer && data.viewerUsername}
			<div
				class="fs-meta mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--fs-line)] pt-4"
			>
				<p class="text-[var(--fs-muted)]">
					<strong class="fs-tabular font-semibold text-[var(--fs-accent)]">
						{data.tasteWithViewer.score}% taste match
					</strong>
					<span> ({data.tasteWithViewer.label})</span>
					{#if data.tasteWithViewer.sharedArtists.length > 0}
						<span>
							· Shared favorites: {data.tasteWithViewer.sharedArtists
								.slice(0, 3)
								.map((a) => a.artistName)
								.join(', ')}
						</span>
					{/if}
				</p>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={`/compare?a=${encodeURIComponent(data.viewerUsername)}&b=${encodeURIComponent(data.profile.username)}`}
					class="font-semibold text-[var(--fs-accent)] hover:underline"
				>
					Compare full crates
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>
		{/if}

		<dl class="mt-6 grid grid-cols-2 gap-4 border-t border-[var(--fs-line)] pt-5 sm:grid-cols-4">
			<div>
				<dt class="fs-meta text-[var(--fs-muted)]">Current streak</dt>
				<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-accent)]">
					{data.milestones.currentStreakDays}
					{data.milestones.currentStreakDays === 1 ? 'day' : 'days'}
				</dd>
			</div>
			<div>
				<dt class="fs-meta text-[var(--fs-muted)]">Longest streak</dt>
				<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-ink)]">
					{data.milestones.longestStreakDays}
					{data.milestones.longestStreakDays === 1 ? 'day' : 'days'}
				</dd>
			</div>
			<div>
				<dt class="fs-meta text-[var(--fs-muted)]">Unique artists</dt>
				<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-ink)]">
					{data.milestones.uniqueArtists.toLocaleString()}
				</dd>
			</div>
			<div>
				<dt class="fs-meta text-[var(--fs-muted)]">Active days</dt>
				<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-ink)]">
					{data.milestones.activeDaysTotal.toLocaleString()}
				</dd>
			</div>
		</dl>

		{#if data.milestones.badges.length > 0}
			<div class="mt-5 border-t border-[var(--fs-line)] pt-4">
				<p class="fs-meta mb-2.5 text-[var(--fs-muted)]">Milestones reached</p>
				<ul class="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
					{#each data.milestones.badges as badge (badge.id)}
						<li
							class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/60 px-3.5 py-2.5"
						>
							<p class="fs-body font-semibold text-[var(--fs-ink)]">{badge.title}</p>
							<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">{badge.detail}</p>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	</section>

	<!-- Listening Charts -->
	<section class="mt-12">
		<div class="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--fs-line)]">
			<h2 class="fs-h2 pb-3">Listening charts</h2>
			<!-- eslint-disable svelte/no-navigation-without-resolve -->
			<nav aria-label="Chart time period" class="flex items-center gap-1">
				{#each [['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']] as [p, label] (p)}
					<a
						href={`${resolve('/users/[identifier]', { identifier: data.profile.username })}?period=${p}`}
						aria-current={data.period === p ? 'page' : undefined}
						class="fs-tab"
					>
						{label}
					</a>
				{/each}
			</nav>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</div>

		<div class="mt-6 grid gap-10 lg:grid-cols-12">
			<div class="lg:col-span-7">
				<h3 class="fs-body mb-4 font-semibold text-[var(--fs-ink)]">Top albums</h3>
				{#if data.stats.topAlbums.length === 0}
					<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">
						No album spins recorded in this period yet.
					</div>
				{:else}
					<div class="grid grid-cols-2 gap-4 sm:grid-cols-3">
						{#each data.stats.topAlbums as album (album.releaseId)}
							<div class="flex flex-col">
								<AlbumArt
									src={album.coverUrl}
									alt={`${album.artistName} · ${album.albumName}`}
									seed={`${album.artistName}:${album.albumName}`}
									sizeClass="aspect-square w-full"
									roundedClass="rounded-xl"
								/>
								<p class="fs-body mt-2.5 truncate font-semibold text-[var(--fs-ink)]">
									{album.albumName}
								</p>
								<div
									class="fs-meta flex items-baseline justify-between gap-2 text-[var(--fs-muted)]"
								>
									<span class="truncate">{album.artistName}</span>
									<span class="fs-tabular shrink-0">
										{album.playCount}
										{album.playCount === 1 ? 'spin' : 'spins'}
									</span>
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</div>

			<div class="lg:col-span-5">
				<h3 class="fs-body mb-4 font-semibold text-[var(--fs-ink)]">Top artists</h3>
				{#if data.stats.topArtists.length === 0}
					<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">No artist spins yet.</div>
				{:else}
					<ol class="fs-panel divide-y divide-[var(--fs-line)] p-4">
						{#each data.stats.topArtists as artist, i (artist.artistName)}
							{@const pct = Math.max(8, Math.round((artist.playCount / maxTopArtistPlays) * 100))}
							<li class="py-2.5 first:pt-0 last:pb-0">
								<div class="fs-body flex items-center justify-between gap-3">
									<span class="min-w-0 truncate font-medium text-[var(--fs-ink)]">
										<span class="fs-tabular mr-2.5 inline-block w-5 text-[var(--fs-muted)]">
											{i + 1}.
										</span>{artist.artistName}
									</span>
									<span class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-accent)]">
										{artist.playCount}
									</span>
								</div>
								<div class="mt-1.5 ml-7 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
									<div
										class="h-full rounded-full bg-[var(--fs-accent)]/75"
										style={`width: ${pct}%`}
									></div>
								</div>
							</li>
						{/each}
					</ol>
				{/if}
			</div>
		</div>
	</section>

	<!-- Current Rotation Crate -->
	{#if data.rotation.length > 0 || data.isOwner}
		<section class="mt-12">
			<div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
				<div>
					<h2 class="fs-h2">Current rotation</h2>
					<p class="fs-meta mt-0.5 max-w-[65ch] text-[var(--fs-muted)]">
						Curated record shelf (up to 10 albums), published as a standard Fediverse/ActivityPub
						collection (ActivityStreams JSON-LD) so other apps and servers can read or follow it.
					</p>
				</div>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={`/users/${encodeURIComponent(data.profile.username)}/rotation`}
					class="fs-meta font-medium text-[var(--fs-accent)] hover:underline"
				>
					ActivityStreams JSON-LD
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>

			{#if data.rotation.length > 0}
				<div class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5">
					{#each data.rotation as item (item.id)}
						<div class="flex flex-col">
							<AlbumArt
								src={item.coverUrl}
								alt={`${item.artistName} · ${item.albumName}`}
								seed={`${item.artistName}:${item.albumName}`}
								sizeClass="aspect-square w-full"
								roundedClass="rounded-xl"
							/>
							<p class="fs-body mt-2 truncate font-semibold text-[var(--fs-ink)]">
								{item.albumName}
							</p>
							<p class="fs-meta truncate text-[var(--fs-muted)]">{item.artistName}</p>
							{#if item.note}
								<p class="fs-meta mt-1 line-clamp-2 text-[var(--fs-muted)]">{item.note}</p>
							{/if}
							{#if data.isOwner}
								<button
									type="button"
									onclick={() => removeFromRotation(item.id)}
									class="fs-meta mt-1.5 self-start text-[var(--fs-muted)] hover:text-[var(--fs-danger)]"
								>
									Remove
								</button>
							{/if}
						</div>
					{/each}
				</div>
			{:else}
				<p class="fs-body text-[var(--fs-muted)]">
					Your rotation shelf is empty. Add up to 10 records you are loving right now.
				</p>
			{/if}

			{#if data.isOwner && data.rotation.length < 10}
				<form onsubmit={addToRotation} class="fs-panel mt-5 grid gap-3 p-4 sm:grid-cols-12">
					<input
						type="text"
						bind:value={rotArtist}
						required
						placeholder="Artist"
						class="fs-input sm:col-span-3"
					/>
					<input
						type="text"
						bind:value={rotAlbum}
						required
						placeholder="Album"
						class="fs-input sm:col-span-4"
					/>
					<input
						type="text"
						bind:value={rotNote}
						placeholder="Liner note (optional)"
						class="fs-input sm:col-span-3"
					/>
					<button type="submit" disabled={rotSaving} class="fs-btn-primary sm:col-span-2">
						Add record
					</button>
				</form>
				{#if rotMsg}
					<p class="fs-meta mt-2 text-[var(--fs-danger)]">{rotMsg}</p>
				{/if}
			{/if}
		</section>
	{/if}

	<!-- Recent Spins -->
	<section class="mt-12">
		<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
			<h2 class="fs-h2">Recent spins</h2>
			{#if data.isOwner}
				<label class="fs-meta flex items-center gap-2 text-[var(--fs-muted)]">
					<input
						type="checkbox"
						bind:checked={alsoPostMastodon}
						class="accent-[var(--fs-accent)]"
					/>
					Cross-post shared spins to {data.profile.instanceDomain}
				</label>
			{/if}
		</div>

		{#if data.stats.recentScrobbles.length === 0}
			<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">No spins recorded yet.</div>
		{:else}
			<ul class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each data.stats.recentScrobbles as item (item.id)}
					<li
						class="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
					>
						<div class="flex min-w-0 items-center gap-3.5">
							<AlbumArt
								src={item.coverUrl}
								alt={item.albumName || item.trackName}
								seed={`${item.artistName}:${item.albumName || item.trackName}`}
								sizeClass="h-11 w-11"
							/>
							<div class="min-w-0 flex-1">
								<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">{item.trackName}</p>
								<p class="fs-meta truncate text-[var(--fs-muted)]">
									{item.artistName}
									{#if item.albumName}
										<span> · {item.albumName}</span>
									{/if}
								</p>
							</div>
						</div>

						<div
							class="flex items-center justify-between gap-3 pl-[3.625rem] sm:shrink-0 sm:justify-end sm:pl-0"
						>
							<div class="fs-meta text-[var(--fs-muted)] sm:order-2 sm:text-right">
								<p class="fs-tabular">{formatTimeAgo(item.listenedAt)}</p>
								<p>
									{item.source}{item.visibility !== 'public' ? ` · ${item.visibility}` : ''}
								</p>
							</div>
							{#if data.isOwner}
								<button
									type="button"
									disabled={sharingKey === item.id}
									onclick={() => shareSpin({ scrobbleId: item.id, key: item.id })}
									class="fs-btn-ghost shrink-0 !px-2.5 !py-1 !text-xs sm:order-1"
								>
									{sharingKey === item.id ? 'Sharing...' : 'Share spin'}
								</button>
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<!-- Recent Likes -->
	{#if data.recentLikes.totalCount > 0}
		<section class="mt-12">
			<div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
				<div>
					<h2 class="fs-h2">Recent likes</h2>
					<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
						Tracks loved from Pano Scrobbler, Web Scrobbler, or ListenBrainz clients.
					</p>
				</div>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={`/users/${encodeURIComponent(data.profile.username)}/likes`}
					class="fs-meta font-medium text-[var(--fs-accent)] hover:underline"
				>
					View all {data.recentLikes.totalCount.toLocaleString()} likes →
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>

			<ul class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each data.recentLikes.items as item (item.normalizedTrackKey)}
					<li class="flex items-center justify-between gap-4 px-4 py-3.5">
						<div class="flex min-w-0 items-center gap-3.5">
							<AlbumArt
								src={item.coverUrl}
								alt={item.albumName || item.trackName}
								seed={`${item.artistName}:${item.albumName || item.trackName}`}
								sizeClass="h-11 w-11"
							/>
							<div class="min-w-0 flex-1">
								<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
									<span class="mr-1.5 text-[var(--fs-accent)]" aria-hidden="true">♥</span>
									{item.trackName}
								</p>
								<p class="fs-meta truncate text-[var(--fs-muted)]">
									{item.artistName}
									{#if item.albumName}
										<span> · {item.albumName}</span>
									{/if}
								</p>
							</div>
						</div>
						<p class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
							{formatTimeAgo(item.createdAt)}
						</p>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<!-- Collage & Studio Tools -->
	<section class="mt-12">
		<h2 class="fs-h2 mb-4">
			{data.isOwner ? 'Listening studio & tools' : 'Collage & live embeds'}
		</h2>

		{#if data.isOwner}
			<div class="fs-panel overflow-hidden">
				<div role="tablist" aria-label="Listening studio tools" class="fs-tablist px-4 pt-1">
					{#each ownerStudioTabs as tab, idx (tab.id)}
						<button
							type="button"
							role="tab"
							id={`studio-tab-${tab.id}`}
							aria-selected={studioTab === tab.id}
							tabindex={studioTab === tab.id ? 0 : -1}
							onclick={() => {
								studioTab = tab.id;
							}}
							onkeydown={(e) => handleStudioTabKeydown(e, idx)}
							class="fs-tab"
						>
							{tab.label}
						</button>
					{/each}
				</div>

				<!-- Panel 1: Collage & Weekly Digest -->
				<div role="tabpanel" aria-labelledby="studio-tab-collage" hidden={studioTab !== 'collage'}>
					<div class="grid gap-8 p-6 lg:grid-cols-12">
						<div class="lg:col-span-6">
							<img
								src={collageImageUrl}
								alt={`${collageSize}x${collageSize} top albums collage for ${data.profile.handle}`}
								class="w-full rounded-xl border border-[var(--fs-line)]"
								loading="lazy"
							/>
						</div>
						<div class="space-y-6 lg:col-span-6">
							<div>
								<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Album cover collage</h3>
								<p class="fs-meta mt-1 text-[var(--fs-muted)]">
									Generate a crisp grid for the active chart window ({data.period === '7d'
										? '7 days'
										: data.period === '30d'
											? '30 days'
											: 'all time'}) with automatic screen-reader alt text.
								</p>
								<div class="mt-4 flex flex-wrap items-center gap-4">
									<label class="fs-meta flex items-center gap-2 text-[var(--fs-muted)]">
										<span>Grid size</span>
										<select bind:value={collageSize} class="fs-input fs-meta py-1.5">
											<option value={3}>3x3</option>
											<option value={4}>4x4</option>
											<option value={5}>5x5</option>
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

								<div class="mt-5 flex flex-wrap items-center gap-3">
									<button
										type="button"
										disabled={postingCollage}
										onclick={postCollage}
										class="fs-btn-primary"
									>
										{postingCollage ? 'Publishing...' : 'Post collage to Fediverse'}
									</button>
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a
										href={collageImageUrl}
										download={`fediscrobble-${data.profile.username}-${collageSize}x${collageSize}-${data.period}.png`}
										class="fs-btn-ghost"
									>
										Download PNG
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								</div>
								{#if collageMsg}
									<p class="fs-meta mt-3 text-[var(--fs-accent)]">{collageMsg}</p>
								{/if}
							</div>

							{#if data.weeklyDigest}
								<div class="border-t border-[var(--fs-line)] pt-5">
									<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Sunday weekly digest</h3>
									<p class="fs-meta mt-1 text-[var(--fs-muted)]">
										Automatically share your 7-day collage every Sunday at 18:00 UTC.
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
										<select
											bind:value={digestSize}
											aria-label="Weekly digest grid size"
											class="fs-input fs-meta py-1.5"
										>
											<option value={3}>3x3</option>
											<option value={4}>4x4</option>
											<option value={5}>5x5</option>
										</select>
										<label class="flex items-center gap-2 text-[var(--fs-ink)]">
											<input
												type="checkbox"
												bind:checked={digestMastodon}
												class="accent-[var(--fs-accent)]"
											/>
											Cross-post to {data.profile.instanceDomain}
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
									{#if digestMsg}
										<p class="fs-meta mt-2.5 text-[var(--fs-accent)]">{digestMsg}</p>
									{/if}
								</div>
							{/if}
						</div>
					</div>
				</div>

				<!-- Panel 2: Mastodon Pill & Embeds -->
				<div role="tabpanel" aria-labelledby="studio-tab-embeds" hidden={studioTab !== 'embeds'}>
					<div class="space-y-5 p-6">
						<div>
							<h3 class="fs-body font-semibold text-[var(--fs-ink)]">
								Enable listening pills on Mastodon &amp; Solarium
							</h3>
							<p class="fs-meta mt-1 max-w-[65ch] text-[var(--fs-muted)]">
								Add this link to one of your Mastodon profile metadata fields. Your FediScrobble
								page includes a matching <code>rel=&quot;me&quot;</code> back-link for verification, and
								clients like Solarium automatically display your live &amp; post-time listening pills.
							</p>
							<div class="mt-3 flex flex-wrap items-center gap-2.5">
								<code
									class="fs-meta rounded-lg bg-[#090c11] px-3.5 py-2 font-mono text-[var(--fs-accent)]"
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
						</div>

						<div class="border-t border-[var(--fs-line)] pt-5">
							<h3 class="fs-body font-semibold text-[var(--fs-ink)]">
								Live SVG badge &amp; public CORS endpoints
							</h3>
							<div class="mt-3">
								<img
									src={`/api/v1/actors/${encodeURIComponent(data.profile.username)}/badge.svg`}
									alt={`Live listening badge for ${data.profile.handle}`}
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
									<dd class="mt-0.5 font-mono break-all text-[var(--fs-ink)]">
										{nowPlayingApiUrl}
									</dd>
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
				</div>

				<!-- Panel 3: Import & Export -->
				<div
					role="tabpanel"
					aria-labelledby="studio-tab-portability"
					hidden={studioTab !== 'portability'}
				>
					<div class="grid gap-8 p-6 md:grid-cols-2">
						<div>
							<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Import Last.fm history</h3>
							<p class="fs-meta mt-1 text-[var(--fs-muted)]">
								Bring your historical plays into FediScrobble quietly without flooding followers.
							</p>

							<div class="mt-4 flex gap-4 border-b border-[var(--fs-line)]">
								<button
									type="button"
									aria-pressed={importMode === 'csv'}
									onclick={() => {
										importMode = 'csv';
									}}
									class="fs-tab {importMode === 'csv'
										? 'border-b-2 border-[var(--fs-accent)] text-[var(--fs-accent)]'
										: ''}"
								>
									Last.fm CSV file
								</button>
								<button
									type="button"
									aria-pressed={importMode === 'api'}
									onclick={() => {
										importMode = 'api';
									}}
									class="fs-tab {importMode === 'api'
										? 'border-b-2 border-[var(--fs-accent)] text-[var(--fs-accent)]'
										: ''}"
								>
									Last.fm username API
								</button>
							</div>

							<form onsubmit={runLastFmImport} class="mt-4 space-y-3">
								{#if importMode === 'csv'}
									<input
										type="file"
										accept=".csv,text/csv"
										onchange={(e) => {
											const files = e.currentTarget.files;
											lastfmFile = files && files.length > 0 ? files[0] : null;
										}}
										class="fs-meta file:fs-meta block w-full text-[var(--fs-muted)] file:mr-3 file:rounded-lg file:border file:border-[var(--fs-control-border)] file:bg-[var(--fs-surface-raised)] file:px-3 file:py-1.5 file:font-medium file:text-[var(--fs-ink)]"
									/>
								{:else}
									<input
										type="text"
										bind:value={lastfmUsername}
										required
										placeholder="Last.fm username"
										class="fs-input w-full"
									/>
									<input
										type="password"
										bind:value={lastfmApiKey}
										placeholder="Last.fm API key (optional if configured on server)"
										class="fs-input w-full"
									/>
								{/if}
								<button type="submit" disabled={importing} class="fs-btn-primary">
									{importing ? 'Importing...' : 'Start Last.fm import'}
								</button>
							</form>

							{#if importMsg}
								<p class="fs-meta mt-3 text-[var(--fs-accent)]">{importMsg}</p>
							{/if}
						</div>

						<div>
							<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Download your archive</h3>
							<p class="fs-meta mt-1 text-[var(--fs-muted)]">
								Your listening history belongs to you. Export every scrobble anytime in standard
								open formats.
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
				</div>

				<!-- Panel 4: Bridges & Migration -->
				<div role="tabpanel" aria-labelledby="studio-tab-bridges" hidden={studioTab !== 'bridges'}>
					<div class="grid gap-8 p-6 md:grid-cols-2">
						<div>
							<h3 class="fs-body font-semibold text-[var(--fs-ink)]">
								ATProto &amp; teal.fm bridge
							</h3>
							<p class="fs-meta mt-1 text-[var(--fs-muted)]">
								Two-way sync between <code>fm.teal.feed.play</code> records on your Bluesky PDS and FediScrobble.
							</p>

							<form onsubmit={saveAtProtoBridge} class="mt-4 space-y-3">
								<input
									type="text"
									bind:value={atHandle}
									required
									placeholder="you.bsky.social or did:plc:..."
									class="fs-input w-full"
								/>
								<input
									type="password"
									bind:value={atAppPassword}
									placeholder={data.atprotoMirror?.hasAppPassword
										? 'App password saved (leave blank to keep)'
										: 'ATProto app password (needed for outbound sync)'}
									class="fs-input w-full"
								/>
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
									<button type="submit" disabled={atSaving} class="fs-btn-primary">
										Save bridge
									</button>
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
											onclick={disconnectAtProto}
											class="fs-btn-ghost text-[var(--fs-danger)]"
										>
											Disconnect
										</button>
									{/if}
								</div>
							</form>

							{#if data.atprotoMirror?.lastError}
								<p class="fs-meta mt-2.5 text-[var(--fs-danger)]">
									Last error: {data.atprotoMirror.lastError}
								</p>
							{/if}
							{#if atMsg}
								<p class="fs-meta mt-2.5 text-[var(--fs-accent)]">{atMsg}</p>
							{/if}
						</div>

						<div class="space-y-5">
							<div>
								<h3 class="fs-body font-semibold text-[var(--fs-ink)]">
									ActivityPub migration &amp; legacy scrobblers
								</h3>
								<p class="fs-meta mt-1 text-[var(--fs-muted)]">
									Configure <code>alsoKnownAs</code> actor aliases or broadcast an ActivityPub
									<code>Move</code> to transfer followers.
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
										onclick={triggerAccountMove}
										class="fs-btn-ghost text-[var(--fs-gold)]"
									>
										Move
									</button>
								</div>
								{#if data.profile.movedToUri}
									<button
										type="button"
										disabled={migrationSaving}
										onclick={cancelMove}
										class="fs-meta mt-2 text-[var(--fs-muted)] hover:text-[var(--fs-ink)]"
									>
										Cancel move redirect
									</button>
								{/if}
								{#if migrationMsg}
									<p class="fs-meta mt-2 text-[var(--fs-accent)]">{migrationMsg}</p>
								{/if}
							</div>

							<p class="fs-meta border-t border-[var(--fs-line)] pt-4 text-[var(--fs-muted)]">
								Legacy Audioscrobbler 2.0 endpoint:
								<code class="font-mono text-[var(--fs-ink)]">{data.publicOrigin}/2.0/</code>
							</p>
						</div>
					</div>
				</div>
			</div>
		{:else}
			<!-- Visitor Collage & Embeds View -->
			<div class="fs-panel grid gap-8 p-6 lg:grid-cols-12">
				<div class="lg:col-span-6">
					<img
						src={collageImageUrl}
						alt={`${collageSize}x${collageSize} top albums collage for ${data.profile.handle}`}
						class="w-full rounded-xl border border-[var(--fs-line)]"
						loading="lazy"
					/>
				</div>
				<div class="space-y-5 lg:col-span-6">
					<div class="flex flex-wrap items-center justify-between gap-3">
						<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Album cover collage</h3>
						<div class="fs-meta flex items-center gap-3">
							<select
								bind:value={collageSize}
								aria-label="Collage grid size"
								class="fs-input fs-meta py-1"
							>
								<option value={3}>3x3</option>
								<option value={4}>4x4</option>
								<option value={5}>5x5</option>
							</select>
							<label class="flex items-center gap-1.5 text-[var(--fs-muted)]">
								<input
									type="checkbox"
									bind:checked={collageLabels}
									class="accent-[var(--fs-accent)]"
								/>
								Titles
							</label>
						</div>
					</div>
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a
						href={collageImageUrl}
						download={`fediscrobble-${data.profile.username}-${collageSize}x${collageSize}-${data.period}.png`}
						class="fs-btn-ghost"
					>
						Download collage PNG
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->

					<div class="border-t border-[var(--fs-line)] pt-5">
						<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Live listening badge</h3>
						<img
							src={`/api/v1/actors/${encodeURIComponent(data.profile.username)}/badge.svg`}
							alt={`Live listening badge for ${data.profile.handle}`}
							class="mt-3 h-8"
						/>
						<p class="fs-meta mt-3 text-[var(--fs-muted)]">
							Public JSON endpoint:
							<code class="font-mono break-all text-[var(--fs-ink)]">{nowPlayingApiUrl}</code>
						</p>
					</div>
				</div>
			</div>
		{/if}
	</section>
</main>
