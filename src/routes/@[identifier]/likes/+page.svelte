<script lang="ts">
	import LikesPage from '../../users/[identifier]/likes/+page.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<LikesPage {data} />
