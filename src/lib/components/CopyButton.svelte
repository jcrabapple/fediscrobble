<script lang="ts">
	import { onDestroy } from 'svelte';
	import { announceAssertive, announcePolite } from '#lib/announcer.svelte';

	interface Props {
		text: string;
		label: string;
		copiedLabel?: string;
		successAnnouncement?: string;
		errorAnnouncement?: string;
		class?: string;
		durationMs?: number;
	}

	let {
		text,
		label,
		copiedLabel = 'Copied',
		successAnnouncement,
		errorAnnouncement = 'Failed to copy to clipboard',
		class: className = 'fs-btn-ghost',
		durationMs = 1800
	}: Props = $props();

	let copied = $state(false);
	let resetTimer: ReturnType<typeof setTimeout> | null = null;

	function clearResetTimer() {
		if (resetTimer !== null) {
			clearTimeout(resetTimer);
			resetTimer = null;
		}
	}

	async function handleCopy() {
		clearResetTimer();
		try {
			if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
				throw new Error('Clipboard API unavailable');
			}
			await navigator.clipboard.writeText(text);
			copied = true;
			announcePolite(successAnnouncement ?? copiedLabel);
			resetTimer = setTimeout(() => {
				copied = false;
				resetTimer = null;
			}, durationMs);
		} catch {
			copied = false;
			announceAssertive(errorAnnouncement);
		}
	}

	onDestroy(() => {
		clearResetTimer();
	});
</script>

<button type="button" onclick={handleCopy} class={className}>
	{copied ? copiedLabel : label}
</button>
