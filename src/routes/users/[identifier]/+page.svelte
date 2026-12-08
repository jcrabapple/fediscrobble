<script lang="ts">
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>{data.profile.displayName} — FediScrobble</title>
	<link rel="alternate" type="application/activity+json" href={data.profile.uri} />
</svelte:head>

<main class="mx-auto max-w-2xl px-6 py-12 text-zinc-100">
	<a href="/" class="text-xs text-zinc-400 hover:text-zinc-200">&larr; FediScrobble</a>

	<section class="mt-6 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
		<div class="flex items-center gap-4">
			{#if data.profile.avatarUrl}
				<img
					src={data.profile.avatarUrl}
					alt={data.profile.displayName}
					class="h-14 w-14 rounded-full border border-zinc-700 object-cover"
				/>
			{/if}
			<div>
				<h1 class="text-xl font-semibold">{data.profile.displayName}</h1>
				<p class="text-sm text-teal-400">{data.profile.handle}</p>
				<p class="mt-1 text-xs text-zinc-400">{data.profile.summary}</p>
			</div>
		</div>

		<div class="mt-6 border-t border-zinc-800 pt-4 text-xs text-zinc-400">
			<p>
				ActivityPub Actor URI:
				<code class="text-zinc-200">{data.profile.uri}</code>
			</p>
			<p class="mt-1">
				Fediverse Account:
				<a
					href={data.profile.mastodonActorUri}
					target="_blank"
					rel="noopener noreferrer"
					class="text-teal-400 underline"
				>
					{data.profile.mastodonActorUri}
				</a>
			</p>
		</div>
	</section>
</main>
