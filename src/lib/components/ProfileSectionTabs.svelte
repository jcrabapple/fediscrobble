<script lang="ts">
	import { getProfileSectionTabs, type ProfileSectionId } from '#lib/profile-navigation';
	import { scrollFade } from '#lib/scroll-fade';

	let {
		basePath,
		activeSection,
		class: className = ''
	}: {
		basePath: string;
		activeSection: ProfileSectionId;
		class?: string;
	} = $props();

	let tabs = $derived(getProfileSectionTabs(basePath));
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->
<nav aria-label="Profile sections" use:scrollFade class="fs-tablist fs-scroll-fade {className}">
	{#each tabs as tab (tab.id)}
		<a href={tab.href} aria-current={activeSection === tab.id ? 'page' : undefined} class="fs-tab">
			{tab.label}
		</a>
	{/each}
</nav>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
