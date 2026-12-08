<script lang="ts">
	import ProfilePage from '../users/[identifier]/+page.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<ProfilePage {data} />
