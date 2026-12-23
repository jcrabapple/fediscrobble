<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		id: string;
		label: string;
		hint?: string;
		class?: string;
		children: Snippet;
	}

	let { id, label, hint, class: className = '', children }: Props = $props();
</script>

<div class="flex min-w-0 flex-col gap-1.5 {className}">
	<label for={id} class="fs-label">{label}</label>
	{@render children()}
	{#if hint}
		<p id={`${id}-hint`} class="fs-meta text-[var(--fs-muted)]">{hint}</p>
	{/if}
</div>
