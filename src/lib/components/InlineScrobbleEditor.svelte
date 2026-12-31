<script lang="ts">
	import { resolve } from '$app/paths';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import MusicBrainzLinker from '#lib/components/MusicBrainzLinker.svelte';
	import {
		applyMusicBrainzMeta,
		countLinkedCatalogIds,
		type MusicBrainzApplyPayload
	} from '#lib/scrobble-edit';

	interface Props {
		mode?: 'single' | 'bulk';
		idPrefix: string;
		track: string;
		artist: string;
		album: string;
		albumArtist: string;
		recordingMbid: string;
		releaseMbid: string;
		isrc: string;
		applyToMatching?: boolean;
		rememberRule?: boolean;
		saving?: boolean;
		error?: string | null;
		errorId?: string;
		disableTrackSpecificCatalogIds?: boolean;
		rememberRuleDisabled?: boolean;
		rememberRuleDisabledReason?: string | null;
		linkerInitialQuery?: string;
		timestampNote?: string;
		submitLabel?: string;
		pendingLabel?: string;
		trackInputEl?: HTMLInputElement | null;
		artistInputEl?: HTMLInputElement | null;
		oncancel: () => void;
	}

	let {
		mode = 'single',
		idPrefix,
		track = $bindable(''),
		artist = $bindable(''),
		album = $bindable(''),
		albumArtist = $bindable(''),
		recordingMbid = $bindable(''),
		releaseMbid = $bindable(''),
		isrc = $bindable(''),
		applyToMatching = $bindable(false),
		rememberRule = $bindable(false),
		saving = false,
		error = null,
		errorId,
		disableTrackSpecificCatalogIds = false,
		rememberRuleDisabled = false,
		rememberRuleDisabledReason = null,
		linkerInitialQuery,
		timestampNote,
		submitLabel,
		pendingLabel = 'Saving…',
		trackInputEl = $bindable<HTMLInputElement | null>(null),
		artistInputEl = $bindable<HTMLInputElement | null>(null),
		oncancel
	}: Props = $props();

	let isBulk = $derived(mode === 'bulk');
	let allowTrackSpecificCatalogIds = $derived(!disableTrackSpecificCatalogIds);
	let effectiveErrorId = $derived(errorId ?? `${idPrefix}-error`);
	let effectiveTimestampNote = $derived(
		timestampNote ??
			(isBulk
				? 'Original listen timestamps are preserved'
				: 'Original listen timestamp is preserved')
	);
	let effectiveSubmitLabel = $derived(submitLabel ?? (isBulk ? 'Apply bulk edit' : 'Save changes'));
	let effectiveLinkerQuery = $derived(
		linkerInitialQuery !== undefined ? linkerInitialQuery : `${artist} ${track}`.trim()
	);
	let linkedCatalogCount = $derived(
		countLinkedCatalogIds(
			{ recordingMbid, releaseMbid, isrc },
			{ includeTrackSpecific: allowTrackSpecificCatalogIds }
		)
	);
	let trackSpecificHint = $derived(
		disableTrackSpecificCatalogIds
			? 'Requires all selected spins to share the same artist and track.'
			: null
	);
	let effectiveRememberRuleDisabled = $derived(saving || rememberRuleDisabled);
	let rulesSettingsHref = $derived(`${resolve('/settings')}?tab=rules`);

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && !saving) {
			e.preventDefault();
			oncancel();
		}
	}

	function handleMusicBrainzApply(meta: MusicBrainzApplyPayload) {
		const next = applyMusicBrainzMeta(
			{
				track,
				artist,
				album,
				albumArtist,
				recordingMbid,
				releaseMbid,
				isrc
			},
			meta,
			{ allowTrackSpecificCatalogIds }
		);
		track = next.track;
		artist = next.artist;
		album = next.album;
		albumArtist = next.albumArtist;
		recordingMbid = next.recordingMbid;
		releaseMbid = next.releaseMbid;
		isrc = next.isrc;
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div onkeydown={handleKeydown}>
	<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
		<FormField
			id={`${idPrefix}-track`}
			label="Track"
			describedBy={error ? effectiveErrorId : undefined}
			invalid={!isBulk && Boolean(error && !track.trim())}
		>
			{#snippet children({ describedby, invalid })}
				<input
					bind:this={trackInputEl}
					id={`${idPrefix}-track`}
					name={isBulk ? undefined : 'trackName'}
					type="text"
					maxlength="300"
					required={!isBulk}
					aria-required={!isBulk ? 'true' : undefined}
					aria-invalid={invalid}
					aria-describedby={describedby}
					placeholder={isBulk ? 'Keep existing' : undefined}
					bind:value={track}
					disabled={saving}
					class="fs-input w-full"
				/>
			{/snippet}
		</FormField>

		<FormField
			id={`${idPrefix}-artist`}
			label="Artist"
			describedBy={error ? effectiveErrorId : undefined}
			invalid={!isBulk && Boolean(error && !artist.trim())}
		>
			{#snippet children({ describedby, invalid })}
				<input
					bind:this={artistInputEl}
					id={`${idPrefix}-artist`}
					name={isBulk ? undefined : 'artistName'}
					type="text"
					maxlength="300"
					required={!isBulk}
					aria-required={!isBulk ? 'true' : undefined}
					aria-invalid={invalid}
					aria-describedby={describedby}
					placeholder={isBulk ? 'Keep existing' : undefined}
					bind:value={artist}
					disabled={saving}
					class="fs-input w-full"
				/>
			{/snippet}
		</FormField>

		<FormField
			id={`${idPrefix}-album`}
			label="Album"
			describedBy={error ? effectiveErrorId : undefined}
		>
			{#snippet children({ describedby })}
				<input
					id={`${idPrefix}-album`}
					name={isBulk ? undefined : 'albumName'}
					type="text"
					maxlength="300"
					aria-describedby={describedby}
					placeholder={isBulk ? 'Keep existing' : undefined}
					bind:value={album}
					disabled={saving}
					class="fs-input w-full"
				/>
			{/snippet}
		</FormField>

		<FormField
			id={`${idPrefix}-album-artist`}
			label="Album artist"
			describedBy={error ? effectiveErrorId : undefined}
		>
			{#snippet children({ describedby })}
				<input
					id={`${idPrefix}-album-artist`}
					name={isBulk ? undefined : 'albumArtist'}
					type="text"
					maxlength="300"
					aria-describedby={describedby}
					placeholder={isBulk ? 'Keep existing' : undefined}
					bind:value={albumArtist}
					disabled={saving}
					class="fs-input w-full"
				/>
			{/snippet}
		</FormField>
	</div>

	<details class="group mt-4 border-t border-[var(--fs-line)] pt-3">
		<summary
			class="flex cursor-pointer list-none items-center justify-between gap-2 py-0.5 text-[var(--fs-muted)] transition-colors select-none hover:text-[var(--fs-ink)] [&::-webkit-details-marker]:hidden"
		>
			<span class="fs-meta flex items-center gap-1.5 font-medium">
				<svg
					aria-hidden="true"
					viewBox="0 0 16 16"
					fill="none"
					stroke="currentColor"
					stroke-width="1.75"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-open:rotate-90"
				>
					<path d="M6 3.5L10.5 8L6 12.5" />
				</svg>
				Catalog IDs &amp; MusicBrainz
			</span>
			{#if linkedCatalogCount > 0}
				<span
					class="fs-meta rounded-full border border-[var(--fs-line)] bg-[var(--fs-surface)] px-2 py-0.5 text-xs font-medium text-[var(--fs-muted)]"
				>
					{linkedCatalogCount} linked
				</span>
			{/if}
		</summary>

		<div class="mt-3 space-y-3">
			<MusicBrainzLinker
				idPrefix={`${idPrefix}-mb`}
				initialQuery={effectiveLinkerQuery}
				defaultSearchType={disableTrackSpecificCatalogIds ? 'release' : 'recording'}
				onapply={handleMusicBrainzApply}
			/>

			<div class="grid grid-cols-1 gap-3 md:grid-cols-3">
				<FormField
					id={`${idPrefix}-recording-mbid`}
					label="Recording MBID"
					hint={trackSpecificHint}
					describedBy={error ? effectiveErrorId : undefined}
				>
					{#snippet children({ describedby })}
						<input
							id={`${idPrefix}-recording-mbid`}
							name={isBulk ? undefined : 'recordingMbid'}
							type="text"
							maxlength="36"
							aria-describedby={describedby}
							placeholder={isBulk
								? disableTrackSpecificCatalogIds
									? 'Requires matching tracks'
									: 'Keep existing'
								: undefined}
							bind:value={recordingMbid}
							disabled={saving || disableTrackSpecificCatalogIds}
							class="fs-input w-full font-mono text-sm disabled:cursor-not-allowed disabled:opacity-55"
						/>
					{/snippet}
				</FormField>

				<FormField
					id={`${idPrefix}-release-mbid`}
					label="Release MBID"
					describedBy={error ? effectiveErrorId : undefined}
				>
					{#snippet children({ describedby })}
						<input
							id={`${idPrefix}-release-mbid`}
							name={isBulk ? undefined : 'releaseMbid'}
							type="text"
							maxlength="36"
							aria-describedby={describedby}
							placeholder={isBulk ? 'Keep existing' : undefined}
							bind:value={releaseMbid}
							disabled={saving}
							class="fs-input w-full font-mono text-sm"
						/>
					{/snippet}
				</FormField>

				<FormField
					id={`${idPrefix}-isrc`}
					label="ISRC"
					hint={trackSpecificHint}
					describedBy={error ? effectiveErrorId : undefined}
				>
					{#snippet children({ describedby })}
						<input
							id={`${idPrefix}-isrc`}
							name={isBulk ? undefined : 'isrc'}
							type="text"
							maxlength="15"
							aria-describedby={describedby}
							placeholder={isBulk
								? disableTrackSpecificCatalogIds
									? 'Requires matching tracks'
									: 'Keep existing'
								: undefined}
							bind:value={isrc}
							disabled={saving || disableTrackSpecificCatalogIds}
							class="fs-input w-full font-mono text-sm disabled:cursor-not-allowed disabled:opacity-55"
						/>
					{/snippet}
				</FormField>
			</div>
		</div>
	</details>

	<div class="mt-4 space-y-2.5">
		{#if !isBulk}
			<label class="flex cursor-pointer items-start gap-2.5 select-none">
				<input
					type="checkbox"
					name="applyToMatching"
					bind:checked={applyToMatching}
					disabled={saving}
					class="mt-0.5 h-4 w-4 shrink-0 rounded accent-[var(--fs-accent)]"
				/>
				<span class="min-w-0">
					<span class="fs-meta block font-medium text-[var(--fs-ink)]">
						Apply to all matching listens
					</span>
					<span class="fs-meta block text-[var(--fs-muted)]">
						Updates other plays with the same original artist and track.
					</span>
				</span>
			</label>
		{/if}

		<div class="flex items-start gap-2.5">
			<input
				id={`${idPrefix}-remember-rule`}
				type="checkbox"
				name={isBulk ? undefined : 'rememberRule'}
				bind:checked={rememberRule}
				disabled={effectiveRememberRuleDisabled}
				aria-describedby={`${idPrefix}-remember-rule-hint`}
				class="mt-0.5 h-4 w-4 shrink-0 rounded accent-[var(--fs-accent)] disabled:cursor-not-allowed disabled:opacity-55"
			/>
			<div class="min-w-0">
				<label
					for={`${idPrefix}-remember-rule`}
					class="fs-meta block font-medium select-none {effectiveRememberRuleDisabled
						? 'cursor-not-allowed text-[var(--fs-muted)]'
						: 'cursor-pointer text-[var(--fs-ink)]'}"
				>
					Remember edit rule
				</label>
				<p id={`${idPrefix}-remember-rule-hint`} class="fs-meta text-[var(--fs-muted)]">
					{#if rememberRuleDisabledReason}
						{rememberRuleDisabledReason}
					{:else}
						Automatically applies this fix to future listens.
					{/if}
					Manage in
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a href={rulesSettingsHref} class="fs-link">Settings → Rules</a>.
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</p>
			</div>
		</div>
	</div>

	{#if error}
		<p id={effectiveErrorId} role="alert" class="fs-meta mt-3 text-[var(--fs-danger)]">
			{error}
		</p>
	{/if}

	<div
		class="mt-4 flex flex-col gap-3 border-t border-[var(--fs-line)] pt-3 sm:flex-row sm:items-center sm:justify-between"
	>
		<p class="fs-meta text-[var(--fs-muted)]">{effectiveTimestampNote}</p>
		<div class="flex items-center justify-end gap-2.5">
			<button type="button" disabled={saving} onclick={oncancel} class="fs-btn-ghost">
				Cancel
			</button>
			<ActionButton type="submit" pending={saving} {pendingLabel} class="fs-btn-primary">
				{effectiveSubmitLabel}
			</ActionButton>
		</div>
	</div>
</div>
