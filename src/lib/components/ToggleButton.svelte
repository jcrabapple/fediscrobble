<script lang="ts">
	import type { Snippet } from 'svelte';

	export type TogglePressedState = boolean | 'mixed';

	interface Props {
		label: string;
		pressed: TogglePressedState;
		contextLabel?: string;
		type?: 'button' | 'submit';
		disabled?: boolean;
		busy?: boolean;
		title?: string;
		class?: string;
		'aria-describedby'?: string;
		onclick?: (event: MouseEvent) => void;
		icon?: Snippet;
	}

	let {
		label,
		pressed,
		contextLabel,
		type = 'button',
		disabled = false,
		busy = false,
		title,
		class: className = 'fs-btn-ghost',
		'aria-describedby': ariaDescribedBy,
		onclick,
		icon
	}: Props = $props();

	let accessibleLabel = $derived.by(() => {
		const trimmedContext = contextLabel?.trim();
		if (!trimmedContext) return undefined;
		return `${label.trim()} ${trimmedContext}`;
	});

	let describedBy = $derived(ariaDescribedBy?.trim() || undefined);
</script>

<button
	{type}
	{disabled}
	{title}
	{onclick}
	aria-pressed={pressed}
	aria-label={accessibleLabel}
	aria-describedby={describedBy}
	aria-busy={busy ? 'true' : undefined}
	class={className}
>
	{#if icon}
		<span class="inline-flex shrink-0 items-center" aria-hidden="true">{@render icon()}</span>
	{/if}
	<span>{label}</span>
</button>
