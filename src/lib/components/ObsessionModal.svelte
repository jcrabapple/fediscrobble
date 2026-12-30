<script lang="ts">
	import { tick } from 'svelte';
	import { announceAssertive, announcePolite } from '#lib/announcer.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import {
		isSameObsessionTrack,
		OBSESSION_REASON_MAX_LENGTH,
		type ObsessionView,
		type ObsessionVisibility
	} from '#lib/obsession';

	export interface ObsessionTrackInput {
		artist: string;
		track: string;
		album?: string | null;
		recordingMbid?: string | null;
		coverUrl?: string | null;
	}

	interface Props {
		open: boolean;
		track: ObsessionTrackInput;
		currentObsession?: ObsessionView | null;
		defaultVisibility?: ObsessionVisibility;
		triggerEl?: HTMLElement | null;
		onclose: () => void;
		onsaved?: (obsession: ObsessionView) => void | Promise<void>;
		oncleared?: () => void | Promise<void>;
	}

	let {
		open,
		track,
		currentObsession = null,
		defaultVisibility = 'public',
		triggerEl = null,
		onclose,
		onsaved,
		oncleared
	}: Props = $props();

	let dialogEl = $state<HTMLDialogElement | null>(null);
	let reasonInputEl = $state<HTMLTextAreaElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;

	let reason = $state('');
	let visibility = $state<ObsessionVisibility>('public');
	let action = $state<'save' | 'clear' | null>(null);
	let busy = $derived(action !== null);
	let inlineError = $state<string | null>(null);

	let isCurrentTrack = $derived(isSameObsessionTrack(currentObsession, track));
	let isReplacingOther = $derived(Boolean(currentObsession && !isCurrentTrack));
	let reasonLength = $derived(reason.length);
	let reasonTooLong = $derived(reasonLength > OBSESSION_REASON_MAX_LENGTH);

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
		if (e.key === 'Escape') {
			if (busy) {
				e.preventDefault();
				return;
			}
			return;
		}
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
		if (e.target !== dialogEl || !dialogEl || busy) return;
		const rect = dialogEl.getBoundingClientRect();
		const clickedOutside =
			e.clientX < rect.left ||
			e.clientX > rect.right ||
			e.clientY < rect.top ||
			e.clientY > rect.bottom;
		if (clickedOutside) {
			onclose();
		}
	}

	function handleDialogCancel(e: Event) {
		if (busy) {
			e.preventDefault();
			return;
		}
		e.preventDefault();
		onclose();
	}

	function handleDialogClose() {
		if (open) {
			onclose();
		}
		restoreFocus();
	}

	let wasOpen = false;
	$effect(() => {
		const el = dialogEl;
		if (!el) return;

		if (open) {
			if (!wasOpen) {
				wasOpen = true;
				inlineError = null;
				if (isSameObsessionTrack(currentObsession, track) && currentObsession) {
					reason = currentObsession.reason ?? '';
					visibility = currentObsession.visibility;
				} else {
					reason = '';
					visibility = currentObsession?.visibility ?? defaultVisibility;
				}
			}

			if (!previouslyFocused && document.activeElement instanceof HTMLElement) {
				previouslyFocused = document.activeElement;
			}

			if (!el.open) {
				void tick().then(() => {
					if (!open || !dialogEl || dialogEl.open) return;
					dialogEl.showModal();
					reasonInputEl?.focus();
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

	async function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		if (busy) return;

		const trimmedReason = reason.trim();
		if (trimmedReason.length > OBSESSION_REASON_MAX_LENGTH) {
			const msg = `Reason must be ${OBSESSION_REASON_MAX_LENGTH} characters or fewer.`;
			inlineError = msg;
			announceAssertive(msg);
			return;
		}

		action = 'save';
		inlineError = null;
		try {
			const res = await fetch('/api/obsession', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					artist: track.artist,
					track: track.track,
					album: track.album || undefined,
					recording_mbid: track.recordingMbid || undefined,
					reason: trimmedReason,
					visibility
				})
			});
			const body = (await res.json().catch(() => ({}))) as {
				active?: ObsessionView;
				error?: string;
			};
			if (!res.ok || !body.active) {
				const msg = body.error ?? 'Could not save obsession.';
				inlineError = msg;
				announceAssertive(msg);
				return;
			}

			const saved: ObsessionView = {
				...body.active,
				cover_url: body.active.cover_url ?? track.coverUrl ?? null
			};
			announcePolite(`Set ${track.track} by ${track.artist} as your obsession.`);
			try {
				await onsaved?.(saved);
			} catch {
				// Mutation succeeded; ignore refresh callback errors
			}
			onclose();
		} catch {
			const msg = 'Network error while saving obsession.';
			inlineError = msg;
			announceAssertive(msg);
		} finally {
			action = null;
		}
	}

	async function handleClear() {
		if (busy) return;
		action = 'clear';
		inlineError = null;
		try {
			const res = await fetch('/api/obsession', { method: 'DELETE' });
			const body = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) {
				const msg = body.error ?? 'Could not end current obsession.';
				inlineError = msg;
				announceAssertive(msg);
				return;
			}

			announcePolite('Ended your current obsession.');
			try {
				await oncleared?.();
			} catch {
				// Mutation succeeded; ignore refresh callback errors
			}
			onclose();
		} catch {
			const msg = 'Network error while ending obsession.';
			inlineError = msg;
			announceAssertive(msg);
		} finally {
			action = null;
		}
	}
</script>

<dialog
	bind:this={dialogEl}
	aria-labelledby={open ? 'obsession-modal-title' : undefined}
	aria-describedby={open ? 'obsession-modal-desc' : undefined}
	oncancel={handleDialogCancel}
	onclose={handleDialogClose}
	onkeydown={handleKeydown}
	onclick={handleBackdropClick}
	class="fs-panel m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto p-6 text-[var(--fs-ink)] backdrop:bg-black/75"
>
	{#if open}
		<div class="flex items-start justify-between gap-4">
			<div>
				<h2 id="obsession-modal-title" class="fs-h2">
					{isCurrentTrack ? 'Edit current obsession' : 'Set as obsession'}
				</h2>
				<p id="obsession-modal-desc" class="fs-meta mt-1 text-[var(--fs-muted)]">
					Highlight this track on your profile for 7 days with an optional note.
				</p>
			</div>
			<button
				type="button"
				disabled={busy}
				onclick={onclose}
				aria-label="Close obsession dialog"
				class="fs-btn-ghost shrink-0 !px-2.5 !py-1 !text-xs"
			>
				Close
			</button>
		</div>

		<div
			class="mt-4 flex items-center gap-3.5 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/60 p-3.5"
		>
			<AlbumArt
				src={track.coverUrl ?? null}
				alt=""
				seed={`${track.artist}:${track.album || track.track}`}
				sizeClass="h-12 w-12"
			/>
			<div class="min-w-0 flex-1">
				<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">{track.track}</p>
				<p class="fs-meta truncate text-[var(--fs-muted)]">
					{track.artist}
					{#if track.album}
						<span> · {track.album}</span>
					{/if}
				</p>
			</div>
		</div>

		{#if isReplacingOther && currentObsession}
			<div
				role="status"
				class="fs-meta mt-4 rounded-xl border border-[var(--fs-gold)]/45 bg-[var(--fs-gold)]/10 px-3.5 py-2.5 text-[var(--fs-ink)]"
			>
				<span class="font-semibold text-[var(--fs-gold)]">Replaces current obsession:</span>
				Setting this track will end
				<strong class="font-semibold">“{currentObsession.track}”</strong> by
				{currentObsession.artist} and move it to your history.
			</div>
		{:else if isCurrentTrack}
			<div
				role="status"
				class="fs-meta mt-4 rounded-xl border border-[var(--fs-accent)]/40 bg-[var(--fs-accent)]/10 px-3.5 py-2.5 text-[var(--fs-ink)]"
			>
				<span class="font-semibold text-[var(--fs-accent)]">Already active:</span>
				Saving updates your note or visibility and resets the 7-day timer.
			</div>
		{/if}

		{#if inlineError}
			<div
				role="alert"
				class="fs-meta mt-4 rounded-xl border border-[var(--fs-danger)]/50 bg-[var(--fs-surface-raised)] px-3.5 py-2.5 text-[var(--fs-danger)]"
			>
				{inlineError}
			</div>
		{/if}

		<form onsubmit={handleSubmit} class="mt-4 space-y-4">
			<div>
				<div class="mb-1.5 flex items-baseline justify-between gap-2">
					<label for="obsession-reason" class="fs-label">Reason (optional)</label>
					<span
						id="obsession-reason-count"
						class="fs-meta fs-tabular {reasonTooLong
							? 'font-semibold text-[var(--fs-danger)]'
							: 'text-[var(--fs-muted)]'}"
					>
						{reasonLength}/{OBSESSION_REASON_MAX_LENGTH}
					</span>
				</div>
				<textarea
					id="obsession-reason"
					bind:this={reasonInputEl}
					bind:value={reason}
					rows={3}
					maxlength={OBSESSION_REASON_MAX_LENGTH}
					disabled={busy}
					aria-describedby="obsession-reason-count"
					placeholder="Why can't you stop playing this track?"
					class="fs-input w-full resize-y"></textarea>
			</div>

			<FormField
				id="obsession-visibility"
				label="Visibility"
				hint="Followers-only obsessions stay hidden from visitors who do not follow you."
			>
				{#snippet children({ describedby })}
					<select
						id="obsession-visibility"
						bind:value={visibility}
						disabled={busy}
						aria-describedby={describedby}
						class="fs-input w-full"
					>
						<option value="public">Public — visible on your profile and obsession history</option>
						<option value="unlisted">
							Unlisted — visible on your profile without public feeds
						</option>
						<option value="followers">
							Followers only — visible only to you and accepted followers
						</option>
					</select>
				{/snippet}
			</FormField>

			<div
				class="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--fs-line)] pt-4"
			>
				<div>
					{#if currentObsession}
						<ActionButton
							type="button"
							pending={action === 'clear'}
							pendingLabel="Ending…"
							disabled={busy}
							onclick={handleClear}
							class="fs-btn-ghost !text-xs text-[var(--fs-danger)] hover:!border-[var(--fs-danger)]/60"
						>
							End current obsession
						</ActionButton>
					{/if}
				</div>

				<div class="flex flex-wrap items-center gap-2.5">
					<button type="button" disabled={busy} onclick={onclose} class="fs-btn-ghost">
						Cancel
					</button>
					<ActionButton
						type="submit"
						pending={action === 'save'}
						pendingLabel="Saving…"
						disabled={busy || reasonTooLong}
						class="fs-btn-primary"
					>
						{isCurrentTrack ? 'Update obsession' : 'Save obsession'}
					</ActionButton>
				</div>
			</div>
		</form>
	{/if}
</dialog>
