<script lang="ts">
	import ObsessionsPage from '../../users/[identifier]/obsessions/+page.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<ObsessionsPage {data} />
