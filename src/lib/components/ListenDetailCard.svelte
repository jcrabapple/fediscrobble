<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { announceAssertive, announcePolite } from '#lib/announcer.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import CopyButton from '#lib/components/CopyButton.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import ObsessionModal from '#lib/components/ObsessionModal.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';
	import { albumHref, artistHref, formatRelativeTime, trackHref } from '#lib/entity-urls';
	import MusicBrainzLinker from '#lib/components/MusicBrainzLinker.svelte';
	import { formatScrobbleSource } from '#lib/format-source';
	import {
		isSameObsessionTrack,
		type ObsessionView,
		type ObsessionVisibility
	} from '#lib/obsession';
	import type { SingleListenDetailDto } from '#lib/server/entities';

	interface Props {
		listen: SingleListenDetailDto;
		isOwner?: boolean;
		backHref: string;
		backLabel: string;
		instanceDomain?: string | null;
		viewerObsession?: ObsessionView | null;
		defaultVisibility?: ObsessionVisibility;
		form?: { action?: string; error?: string } | null;
	}

	let {
		listen,
		isOwner = false,
		backHref,
		backLabel,
		instanceDomain = null,
		viewerObsession = null,
		defaultVisibility = 'public',
		form = null
	}: Props = $props();

	let loveBusy = $state(false);
	let sharing = $state(false);
	let alsoPostMastodon = $state(false);
	let deleteConfirmOpen = $state(false);
	let deleting = $state(false);

	let editing = $state(false);
	let savingEdit = $state(false);
	let editTrack = $state('');
	let editArtist = $state('');
	let editAlbum = $state('');
	let editAlbumArtist = $state('');
	let editRecordingMbid = $state('');
	let editReleaseMbid = $state('');
	let editIsrc = $state('');
	let rememberRule = $state(false);
	let obsessionModalOpen = $state(false);
	let obsessionTriggerEl = $state<HTMLButtonElement | null>(null);
	let viewerObsessionOverride = $state<ObsessionView | null | undefined>(undefined);
	let applyToMatching = $state(false);
	let editError = $state<string | null>(null);
	let editTriggerEl = $state<HTMLButtonElement | null>(null);
	let editTrackInputEl = $state<HTMLInputElement | null>(null);
	let statusBanner = $state<{ text: string; isError: boolean } | null>(null);
	let lastListenId: string | null = null;
	$effect(() => {
		if (lastListenId !== listen.id) {
			lastListenId = listen.id;
			viewerObsessionOverride = undefined;
			obsessionModalOpen = false;
			statusBanner = null;
		}
	});

	let activeViewerObsession = $derived<ObsessionView | null>(
		viewerObsessionOverride !== undefined ? viewerObsessionOverride : viewerObsession
	);
	let isCurrentObsession = $derived(
		isSameObsessionTrack(activeViewerObsession, { artist: listen.artist, track: listen.track })
	);

	function visibilityLabel(vis: string): string {
		if (vis === 'followers') return 'Followers only';
		if (vis === 'unlisted') return 'Unlisted';
		return 'Public';
	}

	function formatDuration(ms: number | null): string | null {
		if (!ms || ms <= 0) return null;
		const totalSec = Math.round(ms / 1000);
		const mins = Math.floor(totalSec / 60);
		const secs = totalSec % 60;
		return `${mins}:${String(secs).padStart(2, '0')}`;
	}

	function formatLocalPlayedAt(iso: string): string {
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return iso;
		return d.toLocaleString(undefined, {
			dateStyle: 'medium',
			timeStyle: 'short'
		});
	}

	async function handleObsessionSaved(saved: ObsessionView) {
		viewerObsessionOverride = saved;
		statusBanner = { text: `Set ${saved.track} as your obsession.`, isError: false };
		try {
			await invalidateAll();
			viewerObsessionOverride = undefined;
		} catch {
			// Keep optimistic override until next refresh
		}
	}

	async function handleObsessionCleared() {
		viewerObsessionOverride = null;
		statusBanner = { text: 'Ended your current obsession.', isError: false };
		try {
			await invalidateAll();
			viewerObsessionOverride = undefined;
		} catch {
			// Keep optimistic override until next refresh
		}
	}

	async function openEditor() {
		if (editing) {
			await closeEditor();
			return;
		}
		editTrack = listen.track;
		editArtist = listen.artist;
		editAlbum = listen.album;
		editAlbumArtist = listen.album_artist ?? '';
		editRecordingMbid = listen.recording_mbid ?? '';
		editReleaseMbid = listen.release_mbid ?? '';
		editIsrc = listen.isrc ?? '';
		rememberRule = false;
		applyToMatching = false;
		editError = null;
		editing = true;
		await tick();
		editTrackInputEl?.focus();
	}

	async function closeEditor() {
		editing = false;
		editError = null;
		await tick();
		if (editTriggerEl?.isConnected) {
			editTriggerEl.focus();
		}
	}

	async function shareSpin() {
		sharing = true;
		statusBanner = null;
		try {
			const res = await fetch('/api/share-spin', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					scrobbleId: listen.id,
					postToMastodon: alsoPostMastodon
				})
			});
			if (!res.ok) {
				statusBanner = { text: `Share failed (${res.status}).`, isError: true };
				return;
			}
			const body = (await res.json().catch(() => ({}))) as { mastodonUrl?: string | null };
			statusBanner = {
				text:
					body.mastodonUrl && instanceDomain
						? `Shared spin to Fediverse and ${instanceDomain}.`
						: 'Shared spin with your followers.',
				isError: false
			};
		} catch (err) {
			statusBanner = {
				text: err instanceof Error ? err.message : 'Network error while sharing.',
				isError: true
			};
		} finally {
			sharing = false;
		}
	}

	let deleteFormEl = $state<HTMLFormElement | null>(null);
	let durationText = $derived(formatDuration(listen.duration_ms));
	let hasFederationMeta = $derived(
		Boolean(
			listen.recording_mbid ||
			listen.release_mbid ||
			listen.track_mbid ||
			listen.isrc ||
			listen.origin_url ||
			listen.ap_activity_uri ||
			listen.atproto_uri
		)
	);
</script>

<div class="mx-auto max-w-[760px]">
	<div class="mb-5">
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<a href={backHref} class="fs-meta fs-link">
			<span aria-hidden="true">←</span>
			{backLabel}
		</a>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</div>

	<StatusBanner
		message={statusBanner?.text ?? (!editing && form?.error ? form.error : null)}
		tone={statusBanner?.isError || (!editing && form?.error) ? 'error' : 'success'}
		variant="box"
		class="mb-5"
	/>

	<article class="fs-panel-warm p-6 sm:p-8">
		<div class="flex flex-col gap-5 sm:flex-row sm:items-start sm:gap-6">
			<AlbumArt
				src={listen.cover_url}
				alt=""
				seed={`${listen.artist}:${listen.album || listen.track}`}
				sizeClass="h-36 w-36"
				roundedClass="rounded-xl"
			/>

			<div class="min-w-0 flex-1">
				<p class="text-xs font-semibold tracking-[0.09em] text-[var(--fs-accent)] uppercase">
					Listen
				</p>
				<h1 class="fs-display mt-1 [overflow-wrap:anywhere]">
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a href={trackHref(listen.artist, listen.track)} class="fs-link text-[var(--fs-ink)]">
						{listen.track}
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</h1>

				<p
					class="fs-body mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[var(--fs-muted)]"
				>
					<span>
						by
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<a href={artistHref(listen.artist)} class="fs-link">{listen.artist}</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</span>
					{#if listen.album}
						<span>
							· on
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a href={albumHref(listen.artist, listen.album)} class="fs-link">{listen.album}</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						</span>
					{/if}
				</p>

				<div class="mt-4 flex flex-wrap items-center gap-3">
					{#if listen.actor.avatar_url}
						<img
							src={listen.actor.avatar_url}
							alt=""
							class="h-8 w-8 shrink-0 rounded-full object-cover"
						/>
					{:else}
						<span
							aria-hidden="true"
							class="fs-meta inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/20 font-semibold text-[var(--fs-accent)]"
						>
							{(listen.actor.display_name || listen.actor.handle).slice(0, 1).toUpperCase()}
						</span>
					{/if}
					<div class="min-w-0">
						{#if listen.actor.username}
							<a
								href={resolve('/users/[identifier]', { identifier: listen.actor.username })}
								class="fs-body fs-link"
							>
								{listen.actor.display_name}
							</a>
						{:else}
							<span class="fs-body font-medium text-[var(--fs-ink)]">
								{listen.actor.display_name}
							</span>
						{/if}
						<span class="fs-meta ml-1.5 text-[var(--fs-muted)]">{listen.actor.handle}</span>
					</div>
				</div>

				<dl class="mt-5 flex flex-wrap gap-x-6 gap-y-2.5 border-t border-[var(--fs-line)] pt-4">
					<div>
						<dt class="fs-meta text-[var(--fs-muted)]">Played</dt>
						<dd class="fs-body fs-tabular font-medium text-[var(--fs-ink)]">
							<time datetime={listen.listened_at} title={`UTC: ${listen.listened_at}`}>
								{formatLocalPlayedAt(listen.listened_at)}
							</time>
							<span class="fs-meta ml-1.5 text-[var(--fs-muted)]">
								({formatRelativeTime(listen.listened_at)})
							</span>
						</dd>
					</div>
					<div>
						<dt class="fs-meta text-[var(--fs-muted)]">Visibility</dt>
						<dd class="fs-body font-medium text-[var(--fs-ink)]">
							{visibilityLabel(listen.visibility)}
						</dd>
					</div>
					<div>
						<dt class="fs-meta text-[var(--fs-muted)]">Source</dt>
						<dd class="fs-body font-medium text-[var(--fs-ink)]">
							{listen.media_player || formatScrobbleSource(listen.source)}
						</dd>
					</div>
					{#if durationText}
						<div>
							<dt class="fs-meta text-[var(--fs-muted)]">Duration</dt>
							<dd class="fs-body fs-tabular font-medium text-[var(--fs-ink)]">{durationText}</dd>
						</div>
					{/if}
				</dl>
			</div>
		</div>

		<div class="mt-6 flex flex-wrap items-center gap-2.5 border-t border-[var(--fs-line)] pt-5">
			<CopyButton
				text={listen.permalink_url}
				label="Copy listen link"
				copiedLabel="Copied listen link"
				successAnnouncement="Copied permanent listen URL"
			/>

			{#if isOwner}
				<form
					method="POST"
					action="?/toggleLove"
					use:enhance={() => {
						loveBusy = true;
						statusBanner = null;
						return async ({ result, update }) => {
							try {
								await update({ reset: false });
								if (result.type === 'success') {
									const loved = Boolean((result.data as { loved?: boolean } | undefined)?.loved);
									announcePolite(
										loved
											? `Loved ${listen.track} by ${listen.artist}.`
											: `Removed ${listen.track} from loved tracks.`
									);
								} else if (result.type === 'failure') {
									statusBanner = {
										text:
											(result.data as { error?: string } | undefined)?.error ??
											'Could not update loved track.',
										isError: true
									};
								}
							} finally {
								loveBusy = false;
							}
						};
					}}
				>
					<input type="hidden" name="score" value={listen.loved_by_viewer ? '0' : '1'} />
					<ActionButton
						type="submit"
						pending={loveBusy}
						pendingLabel="Saving…"
						aria-pressed={listen.loved_by_viewer}
						class="fs-btn-ghost"
					>
						<span aria-hidden="true">{listen.loved_by_viewer ? '♥' : '♡'}</span>
						<span>{listen.loved_by_viewer ? 'Loved' : 'Love'}</span>
					</ActionButton>
				</form>

				<button
					bind:this={editTriggerEl}
					type="button"
					aria-expanded={editing}
					aria-controls="listen-edit-panel"
					onclick={() => void openEditor()}
					class="fs-btn-ghost"
				>
					Edit listen
				</button>

				<button
					bind:this={obsessionTriggerEl}
					type="button"
					aria-pressed={isCurrentObsession}
					onclick={() => {
						statusBanner = null;
						obsessionModalOpen = true;
					}}
					class="fs-btn-ghost"
				>
					<span aria-hidden="true" class={isCurrentObsession ? 'text-[var(--fs-gold)]' : ''}>
						{isCurrentObsession ? '★' : '☆'}
					</span>
					<span>{isCurrentObsession ? 'Current obsession' : 'Set as obsession'}</span>
				</button>

				<ActionButton
					type="button"
					pending={sharing}
					pendingLabel="Sharing…"
					onclick={shareSpin}
					class="fs-btn-ghost"
				>
					Share spin
				</ActionButton>

				{#if instanceDomain}
					<label class="fs-meta ml-1 flex items-center gap-1.5 text-[var(--fs-muted)]">
						<input
							type="checkbox"
							bind:checked={alsoPostMastodon}
							class="accent-[var(--fs-accent)]"
						/>
						Cross-post to {instanceDomain}
					</label>
				{/if}

				<button
					type="button"
					disabled={deleting}
					onclick={() => {
						deleteConfirmOpen = true;
					}}
					class="fs-btn-danger-ghost ml-auto"
				>
					Delete listen
				</button>

				<form
					bind:this={deleteFormEl}
					method="POST"
					action="?/deleteScrobble"
					class="hidden"
					use:enhance={() => {
						deleting = true;
						statusBanner = null;
						return async ({ result, update }) => {
							try {
								await update();
								if (result.type === 'failure') {
									statusBanner = {
										text:
											(result.data as { error?: string } | undefined)?.error ??
											'Could not delete listen. Your play was kept.',
										isError: true
									};
								}
							} finally {
								deleting = false;
							}
						};
					}}
				></form>
			{/if}
		</div>

		{#if isOwner && editing}
			<div
				id="listen-edit-panel"
				class="mt-5 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-4"
			>
				<form
					method="POST"
					action="?/editScrobble"
					novalidate
					use:enhance={() => {
						savingEdit = true;
						editError = null;
						statusBanner = null;
						return async ({ result, update }) => {
							try {
								await update({ reset: false });
								if (result.type === 'success') {
									editing = false;
									statusBanner = {
										text: `Updated ${editTrack.trim()} by ${editArtist.trim()}.`,
										isError: false
									};
									await tick();
									editTriggerEl?.focus();
								} else if (result.type === 'failure') {
									const msg =
										(result.data as { error?: string } | undefined)?.error ??
										'Could not save changes. Your edits are still here.';
									editError = msg;
									announceAssertive(msg);
								}
							} finally {
								savingEdit = false;
							}
						};
					}}
				>
					<div class="mb-4">
						<MusicBrainzLinker
							initialQuery={`${editArtist} ${editTrack}`.trim()}
							onapply={(meta: {
								track?: string;
								artist?: string;
								album?: string;
								recordingMbid?: string;
								releaseMbid?: string;
								isrc?: string;
							}) => {
								if (meta.track) editTrack = meta.track;
								if (meta.artist) editArtist = meta.artist;
								if (meta.album) editAlbum = meta.album;
								if (meta.recordingMbid) editRecordingMbid = meta.recordingMbid;
								if (meta.releaseMbid) editReleaseMbid = meta.releaseMbid;
								if (meta.isrc) editIsrc = meta.isrc;
							}}
						/>
					</div>
					<div class="grid grid-cols-1 gap-3 md:grid-cols-3">
						<FormField id="listen-edit-track" label="Track">
							<input
								bind:this={editTrackInputEl}
								id="listen-edit-track"
								name="trackName"
								type="text"
								maxlength="300"
								required
								bind:value={editTrack}
								disabled={savingEdit}
								class="fs-input w-full"
							/>
						</FormField>
						<FormField id="listen-edit-artist" label="Artist">
							<input
								id="listen-edit-artist"
								name="artistName"
								type="text"
								maxlength="300"
								required
								bind:value={editArtist}
								disabled={savingEdit}
								class="fs-input w-full"
							/>
						</FormField>
						<FormField id="listen-edit-album" label="Album">
							<input
								id="listen-edit-album"
								name="albumName"
								type="text"
								maxlength="300"
								bind:value={editAlbum}
								disabled={savingEdit}
								class="fs-input w-full"
							/>
						</FormField>
						<FormField id="listen-edit-album-artist" label="Album artist">
							<input
								id="listen-edit-album-artist"
								name="albumArtist"
								type="text"
								maxlength="300"
								bind:value={editAlbumArtist}
								disabled={savingEdit}
								class="fs-input w-full"
							/>
						</FormField>
						<FormField id="listen-edit-recording-mbid" label="Recording MBID">
							<input
								id="listen-edit-recording-mbid"
								name="recordingMbid"
								type="text"
								maxlength="36"
								bind:value={editRecordingMbid}
								disabled={savingEdit}
								class="fs-input w-full font-mono text-sm"
							/>
						</FormField>
						<FormField id="listen-edit-release-mbid" label="Release MBID">
							<input
								id="listen-edit-release-mbid"
								name="releaseMbid"
								type="text"
								maxlength="36"
								bind:value={editReleaseMbid}
								disabled={savingEdit}
								class="fs-input w-full font-mono text-sm"
							/>
						</FormField>
						<FormField id="listen-edit-isrc" label="ISRC">
							<input
								id="listen-edit-isrc"
								name="isrc"
								type="text"
								maxlength="12"
								bind:value={editIsrc}
								disabled={savingEdit}
								class="fs-input w-full font-mono text-sm"
							/>
						</FormField>
					</div>
					<div class="mt-3 flex flex-wrap gap-4">
						<label class="fs-meta flex items-center gap-2">
							<input type="checkbox" name="rememberRule" bind:checked={rememberRule} />
							Remember edit rule
						</label>
						<label class="fs-meta flex items-center gap-2">
							<input type="checkbox" name="applyToMatching" bind:checked={applyToMatching} />
							Apply to all matching listens
						</label>
					</div>
					{#if editError}
						<p role="alert" class="fs-meta mt-3 text-[var(--fs-danger)]">{editError}</p>
					{/if}
					<div class="mt-4 flex flex-wrap items-center justify-between gap-3">
						<p class="fs-meta text-[var(--fs-muted)]">Original listen timestamp is preserved.</p>
						<div class="flex items-center gap-2">
							<button
								type="button"
								disabled={savingEdit}
								onclick={() => void closeEditor()}
								class="fs-btn-ghost"
							>
								Cancel
							</button>
							<ActionButton
								type="submit"
								pending={savingEdit}
								pendingLabel="Saving…"
								class="fs-btn-primary"
							>
								Save changes
							</ActionButton>
						</div>
					</div>
				</form>
			</div>
		{/if}
	</article>

	<section class="fs-panel mt-6 p-5">
		<details>
			<summary class="fs-body cursor-pointer font-semibold text-[var(--fs-ink)]">
				Metadata &amp; federation
			</summary>
			<p class="fs-meta mt-2 text-[var(--fs-muted)]">
				Standard MusicBrainz, ActivityPub, and ATProto identifiers so other music apps can link and
				verify this play.
			</p>
			{#if !hasFederationMeta}
				<p class="fs-meta mt-3 text-[var(--fs-muted)]">
					No external MusicBrainz or federation identifiers are attached to this listen yet.
				</p>
			{:else}
				<dl class="fs-meta mt-4 space-y-2.5 text-[var(--fs-muted)]">
					{#if listen.recording_mbid}
						<div>
							<dt>Recording MBID</dt>
							<dd class="font-mono break-all text-[var(--fs-ink)]">{listen.recording_mbid}</dd>
						</div>
					{/if}
					{#if listen.release_mbid}
						<div>
							<dt>Release MBID</dt>
							<dd class="font-mono break-all text-[var(--fs-ink)]">{listen.release_mbid}</dd>
						</div>
					{/if}
					{#if listen.isrc}
						<div>
							<dt>ISRC</dt>
							<dd class="font-mono text-[var(--fs-ink)]">{listen.isrc}</dd>
						</div>
					{/if}
					{#if listen.origin_url}
						<div>
							<dt>Origin URL</dt>
							<dd class="break-all">
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={listen.origin_url}
									target="_blank"
									rel="noopener noreferrer"
									class="fs-link"
								>
									{listen.origin_url}
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</dd>
						</div>
					{/if}
					{#if listen.ap_activity_uri}
						<div>
							<dt>ActivityPub object</dt>
							<dd class="font-mono break-all text-[var(--fs-ink)]">{listen.ap_activity_uri}</dd>
						</div>
					{/if}
					{#if listen.atproto_uri}
						<div>
							<dt>ATProto record</dt>
							<dd class="font-mono break-all text-[var(--fs-ink)]">{listen.atproto_uri}</dd>
						</div>
					{/if}
				</dl>
			{/if}
		</details>
	</section>
</div>

{#if isOwner}
	<ConfirmDialog
		open={deleteConfirmOpen}
		title={`Delete "${listen.track}"?`}
		body={`This removes "${listen.track}" by ${listen.artist} from your listening history and dispatches deletions to synchronized ActivityPub and ATProto copies.`}
		confirmLabel="Delete listen"
		titleId="delete-listen-confirm-title"
		oncancel={() => {
			deleteConfirmOpen = false;
		}}
		onconfirm={() => {
			deleteConfirmOpen = false;
			deleteFormEl?.requestSubmit();
		}}
	/>

	<ObsessionModal
		open={obsessionModalOpen}
		track={{
			artist: listen.artist,
			track: listen.track,
			album: listen.album,
			recordingMbid: listen.recording_mbid,
			coverUrl: listen.cover_url
		}}
		currentObsession={activeViewerObsession}
		{defaultVisibility}
		triggerEl={obsessionTriggerEl}
		onclose={() => {
			obsessionModalOpen = false;
		}}
		onsaved={handleObsessionSaved}
		oncleared={handleObsessionCleared}
	/>
{/if}
