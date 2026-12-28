<script lang="ts">
	import { announcePolite } from '#lib/announcer.svelte';
	import { motion, toggleMotion } from '#lib/motion.svelte';
	import ToggleButton from './ToggleButton.svelte';

	interface Props {
		class?: string;
	}

	let {
		class:
			className = 'fs-btn-ghost min-h-11 gap-1 px-2! py-1.5! text-xs! whitespace-nowrap sm:gap-1.5 sm:px-2.5!'
	}: Props = $props();

	function handleToggle() {
		const isReduced = toggleMotion();
		announcePolite(isReduced ? 'Motion paused' : 'Motion resumed');
	}
</script>

<ToggleButton
	label="Pause motion"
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
