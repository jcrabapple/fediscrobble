<script lang="ts">
	import ReportsPage from '../+page.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<ReportsPage {data} />
