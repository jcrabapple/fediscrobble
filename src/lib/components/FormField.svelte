<script module lang="ts">
	export interface FormFieldSnippetProps {
		describedby: string | undefined;
		invalid: 'true' | undefined;
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		id: string;
		label: string;
		hint?: string | null;
		error?: string | null;
		invalid?: boolean;
		describedBy?: string | null;
		class?: string;
		children: Snippet<[FormFieldSnippetProps]>;
	}

	let {
		id,
		label,
		hint,
		error,
		invalid = false,
		describedBy,
		class: className = '',
		children
	}: Props = $props();

	const trimmedHint = $derived(hint?.trim() ?? '');
	const trimmedError = $derived(error?.trim() ?? '');

	const describedby = $derived.by(() => {
		const ids: string[] = [];
		if (trimmedHint) ids.push(`${id}-hint`);
		if (trimmedError) ids.push(`${id}-error`);
		if (describedBy) {
			for (const token of describedBy.trim().split(/\s+/)) {
				if (token && !ids.includes(token)) {
					ids.push(token);
				}
			}
		}
		return ids.length > 0 ? ids.join(' ') : undefined;
	});

	const ariaInvalid = $derived<'true' | undefined>(trimmedError || invalid ? 'true' : undefined);
</script>

<div class="flex min-w-0 flex-col gap-1.5 {className}">
	<label for={id} class="fs-label">{label}</label>
	{@render children({ describedby, invalid: ariaInvalid })}
	{#if trimmedHint}
		<p id={`${id}-hint`} class="fs-meta text-[var(--fs-muted)]">{trimmedHint}</p>
	{/if}
	{#if trimmedError}
		<p id={`${id}-error`} role="alert" class="fs-meta text-[var(--fs-danger)]">{trimmedError}</p>
	{/if}
</div>
