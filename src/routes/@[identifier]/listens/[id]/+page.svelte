<script lang="ts">
	import ListenPermalinkPage from '../../../users/[identifier]/listens/[id]/+page.svelte';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form?: ActionData } = $props();
</script>

<ListenPermalinkPage {data} {form} />
