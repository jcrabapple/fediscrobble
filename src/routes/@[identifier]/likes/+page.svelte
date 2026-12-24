<script lang="ts">
	import LikesPage from '../../users/[identifier]/likes/+page.svelte';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form?: ActionData } = $props();
</script>

<LikesPage {data} {form} />
