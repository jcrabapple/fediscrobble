<script lang="ts">
	import { announcePolite } from '#lib/announcer.svelte';
	import { motion, toggleMotion } from '#lib/motion.svelte';
	import ToggleButton from './ToggleButton.svelte';

	interface Props {
		class?: string;
	}

	let {
		class:
			className = 'inline-flex cursor-pointer items-center gap-1.5 rounded-md py-1 text-[var(--fs-muted)] transition-colors hover:text-[var(--fs-ink)] aria-pressed:font-medium aria-pressed:text-[var(--fs-accent)] aria-pressed:underline aria-pressed:underline-offset-4'
	}: Props = $props();

	function handleToggle() {
		const isReduced = toggleMotion();
		announcePolite(isReduced ? 'Reduced motion enabled' : 'Reduced motion disabled');
	}
</script>

<ToggleButton
	label="Reduce motion"
	pressed={motion.reduced}
	onclick={handleToggle}
	class={className}
>
	{#snippet icon()}
		<svg viewBox="0 0 16 16" class="h-3.5 w-3.5" fill="currentColor" focusable="false">
			<rect x="3" y="2.5" width="3.5" height="11" rx="1" />
			<rect x="9.5" y="2.5" width="3.5" height="11" rx="1" />
		</svg>
	{/snippet}
</ToggleButton>
