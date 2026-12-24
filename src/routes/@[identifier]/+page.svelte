<script lang="ts">
	import ProfilePage from '../users/[identifier]/+page.svelte';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form?: ActionData } = $props();
</script>

<ProfilePage {data} {form} />
