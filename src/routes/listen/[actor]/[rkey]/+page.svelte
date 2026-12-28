<script lang="ts">
	import ListenDetailCard from '#lib/components/ListenDetailCard.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>{data.listen.track} — {data.listen.artist} · FediScrobble</title>
	<meta
		name="description"
		content={`${data.listen.actor.display_name} listened to ${data.listen.track} by ${data.listen.artist} on FediScrobble.`}
	/>
	<meta property="og:type" content="music.song" />
	<meta
		property="og:title"
		content={`${data.listen.track} — ${data.listen.artist} · FediScrobble`}
	/>
	<meta property="og:url" content={data.listen.permalink_url} />
	<meta property="og:image" content={data.listen.cover_url ?? `${data.publicOrigin}/og-card.png`} />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-6 pb-14 sm:px-6">
	<ListenDetailCard
		listen={data.listen}
		isOwner={false}
		backHref="/listens"
		backLabel="Global listens"
	/>
</main>
