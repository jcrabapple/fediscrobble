<script lang="ts">
	import { page } from '$app/state';
	import ListenDetailCard from '#lib/components/ListenDetailCard.svelte';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form?: ActionData } = $props();

	let useShortPrefix = $derived(page.url.pathname.startsWith('/@'));
	let backHref = $derived(
		data.listen.actor.username
			? `${useShortPrefix ? '/@' : '/users/'}${encodeURIComponent(data.listen.actor.username)}`
			: '/listens'
	);
	let backLabel = $derived(
		data.listen.actor.display_name || data.listen.actor.username || 'Profile'
	);
</script>

<svelte:head>
	<title>{data.listen.track} — {data.listen.artist} · FediScrobble</title>
	{#if data.listen.actor.username}
		<link
			rel="canonical"
			href={`${data.publicOrigin}/users/${encodeURIComponent(data.listen.actor.username)}/listens/${encodeURIComponent(data.listen.id)}`}
		/>
	{/if}
	<meta
		name="description"
		content={`${data.listen.actor.display_name} listened to ${data.listen.track} by ${data.listen.artist} on FediScrobble.`}
	/>
	{#if data.listen.ap_activity_uri}
		<link rel="alternate" type="application/activity+json" href={data.listen.ap_activity_uri} />
	{/if}
	<meta property="og:type" content="music.song" />
	<meta
		property="og:title"
		content={`${data.listen.track} — ${data.listen.artist} · FediScrobble`}
	/>
	<meta
		property="og:description"
		content={`Played by ${data.listen.actor.display_name} on FediScrobble.`}
	/>
	<meta property="og:url" content={data.listen.permalink_url} />
	<meta property="og:image" content={data.listen.cover_url ?? `${data.publicOrigin}/og-card.png`} />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-6 pb-14 sm:px-6">
	<ListenDetailCard
		listen={data.listen}
		isOwner={data.isOwner}
		instanceDomain={data.instanceDomain}
		viewerObsession={data.viewerObsession}
		defaultVisibility={data.defaultVisibility}
		{backHref}
		{backLabel}
		form={form as { action?: string; error?: string } | null}
	/>
</main>
