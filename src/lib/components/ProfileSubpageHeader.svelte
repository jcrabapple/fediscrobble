<script lang="ts">
	import type { Snippet } from 'svelte';
	import ProfileSectionTabs from '#lib/components/ProfileSectionTabs.svelte';
	import type { ProfileSectionId } from '#lib/profile-navigation';

	export interface ProfileSubpageIdentity {
		username?: string | null;
		displayName?: string | null;
		handle: string;
		avatarUrl?: string | null;
	}

	let {
		profile,
		basePath,
		activeSection,
		heading,
		subtitle,
		headingEl = $bindable<HTMLHeadingElement | null>(null),
		headingFocusable = false,
		children
	}: {
		profile: ProfileSubpageIdentity;
		basePath: string;
		activeSection: ProfileSectionId;
		heading: string;
		subtitle?: string | Snippet;
		headingEl?: HTMLHeadingElement | null;
		headingFocusable?: boolean;
		children?: Snippet;
	} = $props();

	let displayName = $derived(profile.displayName || profile.username || profile.handle);
	let avatarInitial = $derived(displayName.replace(/^@+/, '').slice(0, 1).toUpperCase() || '?');
</script>

<section aria-label="Listener profile" class="fs-panel-warm mb-8 overflow-hidden">
	<div class="flex items-center gap-4 p-5 sm:gap-5 sm:p-6">
		{#if profile.avatarUrl}
			<img
				src={profile.avatarUrl}
				alt={`${displayName} avatar`}
				class="h-14 w-14 shrink-0 rounded-full border border-[var(--fs-line)] object-cover sm:h-16 sm:w-16"
			/>
		{:else}
			<div
				aria-hidden="true"
				class="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] text-xl font-bold text-[var(--fs-accent)] sm:h-16 sm:w-16"
			>
				{avatarInitial}
			</div>
		{/if}

		<div class="min-w-0">
			<p class="truncate text-2xl font-bold tracking-tight text-[var(--fs-ink)] sm:text-3xl">
				{displayName}
			</p>
			<p class="fs-meta mt-0.5 truncate text-[var(--fs-muted)]">{profile.handle}</p>
		</div>
	</div>

	<div class="border-t border-[var(--fs-line)]/80 px-5 sm:px-6">
		<ProfileSectionTabs {basePath} {activeSection} class="border-b-0" />
	</div>
</section>

<div class="mb-6">
	{#if headingFocusable}
		<h1 bind:this={headingEl} tabindex="-1" class="fs-h2 text-[var(--fs-ink)]">
			{heading}
		</h1>
	{:else}
		<h1 bind:this={headingEl} class="fs-h2 text-[var(--fs-ink)]">
			{heading}
		</h1>
	{/if}
	{#if subtitle}
		{#if typeof subtitle === 'string'}
			<p class="fs-meta mt-1 text-[var(--fs-muted)]">{subtitle}</p>
		{:else}
			{@render subtitle()}
		{/if}
	{/if}
	{#if children}
		{@render children()}
	{/if}
</div>
