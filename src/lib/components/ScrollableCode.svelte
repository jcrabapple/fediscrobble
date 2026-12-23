<script lang="ts">
	interface Props {
		code: string;
		label: string;
		class?: string;
	}

	let { code, label, class: className = 'overflow-x-auto rounded-xl p-4' }: Props = $props();
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<pre
	tabindex="0"
	role="region"
	aria-label={label}
	class="fs-meta bg-[#090c11] font-mono text-[var(--fs-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fs-accent)] {className}">{code}</pre>
