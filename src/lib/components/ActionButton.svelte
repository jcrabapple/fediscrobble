<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';

	interface Props extends Omit<HTMLButtonAttributes, 'type' | 'disabled' | 'aria-busy' | 'class'> {
		type?: 'button' | 'submit' | 'reset';
		pending?: boolean;
		pendingLabel?: string;
		disabled?: boolean;
		class?: string;
		children?: Snippet;
	}

	let {
		type = 'button',
		pending = false,
		pendingLabel,
		disabled = false,
		class: className = 'fs-btn-primary',
		children,
		...rest
	}: Props = $props();
</script>

<button {type} disabled={disabled || pending} aria-busy={pending} class={className} {...rest}>
	{#if pending && pendingLabel}
		{pendingLabel}
	{:else if children}
		{@render children()}
	{/if}
</button>
