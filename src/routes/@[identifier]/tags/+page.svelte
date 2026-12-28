<script lang="ts">
	import UserTagsPage from '../../users/[identifier]/tags/+page.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<UserTagsPage {data} />
