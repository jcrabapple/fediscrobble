<script lang="ts">
	import { tick } from 'svelte';

	interface Props {
		open: boolean;
		title: string;
		body: string;
		confirmLabel?: string;
		cancelLabel?: string;
		titleId?: string;
		confirmClass?: string;
		onconfirm: () => void | Promise<void>;
		oncancel: () => void;
	}

	let {
		open,
		title,
		body,
		confirmLabel = 'Confirm',
		cancelLabel = 'Cancel',
		titleId = 'confirm-dialog-title',
		confirmClass = 'fs-btn-primary bg-[var(--fs-danger)] text-[#1a0508] hover:bg-[#ff94a1]',
		onconfirm,
		oncancel
	}: Props = $props();

	let dialogEl = $state<HTMLDialogElement | null>(null);
	let cancelButtonEl = $state<HTMLButtonElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;
	let bodyId = $derived(`${titleId}-body`);

	function restoreFocus() {
		const target = previouslyFocused;
		previouslyFocused = null;
		if (target && target.isConnected) {
			target.focus();
		}
	}

	$effect(() => {
		const el = dialogEl;
		if (!el) return;

		if (open) {
			if (!el.open) {
				if (!previouslyFocused && document.activeElement instanceof HTMLElement) {
					previouslyFocused = document.activeElement;
				}
				void tick().then(() => {
					if (!open || !dialogEl || dialogEl.open) return;
					dialogEl.showModal();
					if (!dialogEl.contains(document.activeElement)) {
						cancelButtonEl?.focus();
					}
				});
			}
		} else if (el.open) {
			el.close();
		} else if (previouslyFocused) {
			restoreFocus();
		}
	});

	function handleClose() {
		if (open) {
			oncancel();
		}
		restoreFocus();
	}
</script>

<dialog
	bind:this={dialogEl}
	aria-labelledby={open ? titleId : undefined}
	aria-describedby={open && body ? bodyId : undefined}
	onclose={handleClose}
	class="fs-panel m-auto max-w-md p-6 text-[var(--fs-ink)] backdrop:bg-black/70"
>
	{#if open}
		<h2 id={titleId} class="fs-h2">{title}</h2>
		<p id={bodyId} class="fs-body mt-2 text-[var(--fs-muted)]">{body}</p>
		<div class="mt-6 flex justify-end gap-3">
			<button bind:this={cancelButtonEl} type="button" onclick={oncancel} class="fs-btn-ghost">
				{cancelLabel}
			</button>
			<button type="button" onclick={onconfirm} class={confirmClass}>
				{confirmLabel}
			</button>
		</div>
	{/if}
</dialog>
