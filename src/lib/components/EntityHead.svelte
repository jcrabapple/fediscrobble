<script lang="ts">
	interface Props {
		title: string;
		description: string;
		ogType: 'music.musician' | 'music.album' | 'music.song';
		ogDescription: string;
		canonicalUrl: string;
		imageUrl: string;
	}

	let { title, description, ogType, ogDescription, canonicalUrl, imageUrl }: Props = $props();
</script>

<svelte:head>
	<title>{title}</title>
	<meta name="description" content={description} />
	{#if canonicalUrl}
		<link rel="canonical" href={canonicalUrl} />
	{/if}
	<meta property="og:type" content={ogType} />
	<meta property="og:title" content={title} />
	<meta property="og:description" content={ogDescription} />
	<meta property="og:url" content={canonicalUrl} />
	<meta property="og:image" content={imageUrl} />
</svelte:head>
