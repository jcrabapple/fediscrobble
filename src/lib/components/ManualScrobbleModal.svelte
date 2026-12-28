<script module lang="ts">
	export interface ManualScrobbleValues {
		artistName?: string;
		trackName?: string;
		albumName?: string;
		timestampMode?: 'now' | 'custom';
		listenedAt?: string;
		visibility?: 'public' | 'unlisted' | 'followers';
	}
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import FormField from '#lib/components/FormField.svelte';
	import { announceAssertive } from '#lib/announcer.svelte';

	type Visibility = 'public' | 'unlisted' | 'followers';

	interface Props {
		open: boolean;
		actionHref: string;
		defaultVisibility: Visibility;
		triggerEl?: HTMLElement | null;
		serverError?: string | null;
		serverDuplicate?: boolean;
		serverValues?: ManualScrobbleValues | null;
		onclose: () => void;
		onrecorded: (payload: { trackName: string; artistName: string }) => void | Promise<void>;
	}

	let {
		open,
		actionHref,
		defaultVisibility,
		triggerEl = null,
		serverError = null,
		serverDuplicate = false,
		serverValues = null,
		onclose,
		onrecorded
	}: Props = $props();

	let dialogEl = $state<HTMLDialogElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;

	let artistName = $state('');
	let trackName = $state('');
	let albumName = $state('');
	let timestampMode = $state<'now' | 'custom'>('now');
	let listenedAt = $state('');
	let visibility = $state<Visibility>('public');
	let tzOffsetMinutes = $state('');
	let submitting = $state(false);
	let inlineError = $state<string | null>(null);
	let isDuplicate = $state(false);

	let initializedFromServer = false;
	$effect(() => {
		if (!initializedFromServer) {
			initializedFromServer = true;
			visibility = serverValues?.visibility ?? defaultVisibility;
			if (serverValues) {
				artistName = serverValues.artistName ?? '';
				trackName = serverValues.trackName ?? '';
				albumName = serverValues.albumName ?? '';
				timestampMode = serverValues.timestampMode === 'custom' ? 'custom' : 'now';
				listenedAt = serverValues.listenedAt ?? '';
			}
			if (serverError) {
				inlineError = serverError;
				isDuplicate = serverDuplicate;
			}
		}
	});

	function formatLocalDateTimeInput(date: Date): string {
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
	}

	function maxLocalDateTimeInput(): string {
		return formatLocalDateTimeInput(new Date(Date.now() + 5 * 60 * 1000));
	}

	function resetFormFields() {
		artistName = '';
		trackName = '';
		albumName = '';
		timestampMode = 'now';
		listenedAt = '';
		visibility = defaultVisibility;
		inlineError = null;
		isDuplicate = false;
	}

	function restoreFocus() {
		const target = triggerEl ?? previouslyFocused;
		previouslyFocused = null;
		if (target && target.isConnected) {
			target.focus();
		}
	}

	function getFocusableElements(container: HTMLElement): HTMLElement[] {
		const selector = [
			'a[href]',
			'button:not(:disabled)',
			'input:not(:disabled):not([type="hidden"])',
			'select:not(:disabled)',
			'textarea:not(:disabled)',
			'[tabindex]:not([tabindex="-1"])'
		].join(',');
		return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
			(el) => el.offsetParent !== null || el === document.activeElement
		);
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key !== 'Tab' || !dialogEl) return;
		const focusables = getFocusableElements(dialogEl);
		if (focusables.length === 0) return;

		const first = focusables[0];
		const last = focusables[focusables.length - 1];
		const active = document.activeElement as HTMLElement | null;

		if (e.shiftKey) {
			if (!active || active === first || !dialogEl.contains(active)) {
				e.preventDefault();
				last.focus();
			}
		} else if (!active || active === last || !dialogEl.contains(active)) {
			e.preventDefault();
			first.focus();
		}
	}

	function handleBackdropClick(e: MouseEvent) {
		if (e.target === dialogEl && !submitting) {
			onclose();
		}
	}

	function handleDialogClose() {
		if (open) {
			onclose();
		}
		restoreFocus();
	}

	function handleTimestampModeChange(mode: 'now' | 'custom') {
		timestampMode = mode;
		if (mode === 'custom' && !listenedAt) {
			listenedAt = formatLocalDateTimeInput(new Date());
		}
	}

	let wasOpen = false;
	$effect(() => {
		const el = dialogEl;
		if (!el) return;

		if (open) {
			tzOffsetMinutes = String(new Date().getTimezoneOffset());
			if (!wasOpen) {
				wasOpen = true;
				if (!inlineError) {
					visibility = defaultVisibility;
				}
			}

			if (!previouslyFocused && document.activeElement instanceof HTMLElement) {
				previouslyFocused = document.activeElement;
			}

			if (!el.open) {
				void tick().then(() => {
					if (!open || !dialogEl || dialogEl.open) return;
					dialogEl.showModal();
					const firstInput = dialogEl.querySelector<HTMLInputElement>('#manual-artist');
					firstInput?.focus();
				});
			}
		} else {
			wasOpen = false;
			if (el.open) {
				el.close();
			} else if (previouslyFocused) {
				restoreFocus();
			}
		}
	});
</script>

<dialog
	bind:this={dialogEl}
	aria-labelledby="manual-scrobble-title"
	aria-describedby="manual-scrobble-desc"
	onclose={handleDialogClose}
	onkeydown={handleKeydown}
	onclick={handleBackdropClick}
	class="fs-panel m-auto w-[calc(100%-2rem)] max-w-lg border border-[var(--fs-control-border)] bg-[var(--fs-surface)] p-6 text-[var(--fs-ink)] backdrop:bg-black/70"
>
	<div class="flex items-start justify-between gap-4">
		<div>
			<h2 id="manual-scrobble-title" class="fs-h2">Log a spin</h2>
			<p id="manual-scrobble-desc" class="fs-meta mt-1 text-[var(--fs-muted)]">
				Record a track played on vinyl, CD, radio, or offline.
			</p>
		</div>
		<button
			type="button"
			onclick={onclose}
			disabled={submitting}
			aria-label="Close Log a spin dialog"
			class="fs-btn-ghost -mt-1 -mr-1 shrink-0 !px-2.5 !py-1.5"
		>
			✕
		</button>
	</div>

	{#if inlineError}
		<div
			id="manual-scrobble-error"
			role={isDuplicate ? 'status' : 'alert'}
			class="fs-meta mt-4 rounded-xl border px-3.5 py-2.5 {isDuplicate
				? 'border-[var(--fs-gold)]/50 bg-[var(--fs-gold)]/10 text-[var(--fs-gold)]'
				: 'border-[var(--fs-danger)]/50 bg-[var(--fs-danger)]/10 text-[var(--fs-danger)]'}"
		>
			{inlineError}
		</div>
	{/if}

	<form
		method="POST"
		action={actionHref}
		class="mt-5 space-y-4"
		use:enhance={() => {
			submitting = true;
			inlineError = null;
			isDuplicate = false;
			tzOffsetMinutes = String(new Date().getTimezoneOffset());

			const submittedArtist = artistName.trim();
			const submittedTrack = trackName.trim();

			return async ({ result, update }) => {
				try {
					if (result.type === 'success') {
						const payload = result.data as { trackName?: string; artistName?: string } | undefined;
						const loggedTrack = payload?.trackName ?? submittedTrack;
						const loggedArtist = payload?.artistName ?? submittedArtist;
						resetFormFields();
						await update({ reset: false, invalidateAll: false });
						await onrecorded({ trackName: loggedTrack, artistName: loggedArtist });
					} else if (result.type === 'failure') {
						await update({ reset: false, invalidateAll: false });
						const payload = result.data as { error?: string; duplicate?: boolean } | undefined;
						const msg = payload?.error ?? 'Could not log spin. Check your input and try again.';
						inlineError = msg;
						isDuplicate = Boolean(payload?.duplicate);
						announceAssertive(msg);
					} else if (result.type === 'error') {
						const msg = 'Could not log spin right now. Please try again.';
						inlineError = msg;
						isDuplicate = false;
						announceAssertive(msg);
					}
				} finally {
					submitting = false;
				}
			};
		}}
	>
		<input type="hidden" name="tzOffsetMinutes" value={tzOffsetMinutes} />

		<FormField
			id="manual-artist"
			label="Artist"
			describedBy={inlineError ? 'manual-scrobble-error' : undefined}
			invalid={Boolean(inlineError) && !isDuplicate}
		>
			{#snippet children({ describedby, invalid })}
				<input
					id="manual-artist"
					name="artistName"
					type="text"
					bind:value={artistName}
					required
					maxlength="300"
					autocomplete="off"
					autocapitalize="words"
					aria-describedby={describedby}
					aria-invalid={invalid}
					placeholder="e.g. Boards of Canada"
					class="fs-input w-full"
				/>
			{/snippet}
		</FormField>

		<FormField
			id="manual-track"
			label="Track"
			describedBy={inlineError ? 'manual-scrobble-error' : undefined}
			invalid={Boolean(inlineError) && !isDuplicate}
		>
			{#snippet children({ describedby, invalid })}
				<input
					id="manual-track"
					name="trackName"
					type="text"
					bind:value={trackName}
					required
					maxlength="300"
					autocomplete="off"
					autocapitalize="sentences"
					aria-describedby={describedby}
					aria-invalid={invalid}
					placeholder="e.g. Roygbiv"
					class="fs-input w-full"
				/>
			{/snippet}
		</FormField>

		<FormField
			id="manual-album"
			label="Album (optional)"
			hint="Adding an album lets FediScrobble look up cover artwork."
			describedBy={inlineError ? 'manual-scrobble-error' : undefined}
			invalid={Boolean(inlineError) && !isDuplicate}
		>
			{#snippet children({ describedby, invalid })}
				<input
					id="manual-album"
					name="albumName"
					type="text"
					bind:value={albumName}
					maxlength="300"
					autocomplete="off"
					autocapitalize="words"
					aria-describedby={describedby}
					aria-invalid={invalid}
					placeholder="e.g. Music Has the Right to Children"
					class="fs-input w-full"
				/>
			{/snippet}
		</FormField>

		<fieldset class="space-y-2.5">
			<legend class="fs-label">When did you listen?</legend>
			<div class="grid grid-cols-2 gap-2.5">
				<label
					class="fs-meta flex cursor-pointer items-center gap-2 rounded-[0.625rem] border px-3 py-2 transition-colors {timestampMode ===
					'now'
						? 'border-[var(--fs-accent)] bg-[var(--fs-accent)]/10 text-[var(--fs-ink)]'
						: 'border-[var(--fs-control-border)] bg-[#0d1118] text-[var(--fs-muted)] hover:border-[#7c92b5]'}"
				>
					<input
						type="radio"
						name="timestampMode"
						value="now"
						checked={timestampMode === 'now'}
						onchange={() => handleTimestampModeChange('now')}
						class="accent-[var(--fs-accent)]"
					/>
					<span class="font-medium">Now</span>
				</label>
				<label
					class="fs-meta flex cursor-pointer items-center gap-2 rounded-[0.625rem] border px-3 py-2 transition-colors {timestampMode ===
					'custom'
						? 'border-[var(--fs-accent)] bg-[var(--fs-accent)]/10 text-[var(--fs-ink)]'
						: 'border-[var(--fs-control-border)] bg-[#0d1118] text-[var(--fs-muted)] hover:border-[#7c92b5]'}"
				>
					<input
						type="radio"
						name="timestampMode"
						value="custom"
						checked={timestampMode === 'custom'}
						onchange={() => handleTimestampModeChange('custom')}
						class="accent-[var(--fs-accent)]"
					/>
					<span class="font-medium">Custom time</span>
				</label>
			</div>

			{#if timestampMode === 'custom'}
				<div class="pt-1">
					<FormField
						id="manual-listened-at"
						label="Date and time"
						hint="Pick a past date and time (up to 5 minutes ahead of now)."
						describedBy={inlineError ? 'manual-scrobble-error' : undefined}
						invalid={Boolean(inlineError) && !isDuplicate}
					>
						{#snippet children({ describedby, invalid })}
							<input
								id="manual-listened-at"
								name="listenedAt"
								type="datetime-local"
								bind:value={listenedAt}
								required
								max={maxLocalDateTimeInput()}
								aria-describedby={describedby}
								aria-invalid={invalid}
								class="fs-input fs-tabular w-full"
							/>
						{/snippet}
					</FormField>
				</div>
			{/if}
		</fieldset>

		<FormField
			id="manual-visibility"
			label="Visibility"
			describedBy={inlineError ? 'manual-scrobble-error' : undefined}
			invalid={Boolean(inlineError) && !isDuplicate}
		>
			{#snippet children({ describedby, invalid })}
				<select
					id="manual-visibility"
					name="visibility"
					bind:value={visibility}
					aria-describedby={describedby}
					aria-invalid={invalid}
					class="fs-input w-full"
				>
					<option value="public">Public (club charts &amp; relay)</option>
					<option value="unlisted">Unlisted (profile &amp; followers — hidden from Club)</option>
					<option value="followers">Followers only (private)</option>
				</select>
			{/snippet}
		</FormField>

		<div
			class="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--fs-line)] pt-4"
		>
			<button type="button" onclick={onclose} disabled={submitting} class="fs-btn-ghost">
				Cancel
			</button>
			<button type="submit" disabled={submitting} class="fs-btn-primary">
				{submitting ? 'Logging…' : 'Log spin'}
			</button>
		</div>
	</form>
</dialog>
