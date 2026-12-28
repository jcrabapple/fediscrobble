<script lang="ts">
	import {
		createStatusAnnouncementTracker,
		type StatusBannerTone,
		type StatusBannerVariant
	} from '#lib/status-banner';

	interface Props {
		id?: string;
		message: string | null | undefined;
		tone?: StatusBannerTone;
		variant?: StatusBannerVariant;
		announceKey?: string | number;
		class?: string;
	}

	let {
		id,
		message,
		tone = 'success',
		variant = 'inline',
		announceKey,
		class: className = ''
	}: Props = $props();

	const trimmedMessage = $derived(message?.trim() ?? '');
	const tracker = createStatusAnnouncementTracker();

	const inlineToneClass = $derived.by(() => {
		if (tone === 'error') return 'text-[var(--fs-danger)]';
		if (tone === 'warning') return 'text-[var(--fs-gold)]';
		return 'text-[var(--fs-accent)]';
	});

	const boxToneClass = $derived.by(() => {
		if (tone === 'error') return 'border-[var(--fs-danger)]/50 text-[var(--fs-danger)]';
		if (tone === 'warning') return 'border-[var(--fs-gold)]/45 text-[var(--fs-gold)]';
		return 'border-[var(--fs-accent)]/40 text-[var(--fs-accent)]';
	});

	$effect(() => {
		tracker.announce(trimmedMessage, tone, announceKey);
	});
</script>

{#if trimmedMessage}
	{#if variant === 'box'}
		<div
			id={id || undefined}
			class="fs-meta rounded-xl border bg-[var(--fs-surface)] px-4 py-2.5 {boxToneClass} {className}"
		>
			{trimmedMessage}
		</div>
	{:else}
		<p id={id || undefined} class="fs-meta {inlineToneClass} {className}">
			{trimmedMessage}
		</p>
	{/if}
{/if}
