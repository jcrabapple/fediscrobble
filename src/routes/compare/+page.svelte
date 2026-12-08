<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>Taste Compatibility — FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-4xl px-6 py-10 text-zinc-100">
	<div class="mb-6 flex items-center justify-between">
		<a href={resolve('/')} class="text-xs text-zinc-400 hover:text-zinc-200">
			&larr; Home &amp; Leaderboards
		</a>
		<a href={resolve('/friends')} class="text-xs text-teal-400 hover:underline">Listening Room</a>
	</div>

	<section class="rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
		<h1 class="text-xl font-semibold text-teal-400">Taste Compatibility</h1>
		<p class="mt-1 text-xs text-zinc-400">
			Compare listening overlap with any local or federated listener (`alice` or
			`@friend@other.scrobble.site`).
		</p>

		<form method="GET" action="/compare" class="mt-4 grid gap-3 sm:grid-cols-12">
			<input
				type="text"
				name="a"
				required
				value={data.handleA}
				placeholder="Listener A (e.g. alice)"
				class="rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 sm:col-span-4"
			/>
			<input
				type="text"
				name="b"
				required
				value={data.handleB}
				placeholder="Listener B (e.g. @bob@other.site)"
				class="rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 sm:col-span-4"
			/>
			<select
				name="period"
				value={data.period}
				class="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-200 sm:col-span-2"
			>
				<option value="30d">30 days</option>
				<option value="all">All time</option>
			</select>
			<button
				type="submit"
				class="rounded-md bg-teal-500 px-3 py-2 text-xs font-semibold text-zinc-950 hover:bg-teal-400 sm:col-span-2"
			>
				Compare
			</button>
		</form>

		{#if data.errorMessage}
			<p
				class="mt-4 rounded-md border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300"
			>
				{data.errorMessage}
			</p>
		{/if}
	</section>

	{#if data.comparison}
		<section class="mt-6 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
			<div class="flex flex-wrap items-center justify-between gap-4">
				<div>
					<p class="text-xs tracking-wide text-zinc-400 uppercase">
						{data.comparison.period === '30d' ? '30-Day' : 'All-Time'} Compatibility
					</p>
					<h2 class="mt-1 text-2xl font-bold text-zinc-100">
						{data.comparison.score}% <span class="text-teal-400">· {data.comparison.label}</span>
					</h2>
					<p class="mt-1 text-xs text-zinc-400">
						{data.comparison.actorA.displayName} ({data.comparison.actorA.totalScrobbles} plays) &harr;
						{data.comparison.actorB.displayName} ({data.comparison.actorB.totalScrobbles} plays)
					</p>
				</div>
				<div class="w-full max-w-xs">
					<div class="h-3 w-full overflow-hidden rounded-full bg-zinc-800">
						<div
							class="h-full rounded-full bg-teal-400 transition-all"
							style={`width: ${data.comparison.score}%`}
						></div>
					</div>
				</div>
			</div>

			<div class="mt-6 grid gap-6 md:grid-cols-2">
				<div>
					<h3 class="mb-2 text-xs font-semibold tracking-wide text-zinc-400 uppercase">
						Shared Artists
					</h3>
					{#if data.comparison.sharedArtists.length === 0}
						<p class="text-xs text-zinc-500">No shared artists in this window yet.</p>
					{:else}
						<ul
							class="divide-y divide-zinc-800 rounded-lg border border-zinc-800 bg-zinc-950/50 text-xs"
						>
							{#each data.comparison.sharedArtists as artist (artist.artistName)}
								<li class="flex items-center justify-between px-3 py-2">
									<span class="font-medium text-zinc-200">{artist.artistName}</span>
									<span class="font-mono text-[11px] text-zinc-400">
										{artist.playsA} / {artist.playsB}
									</span>
								</li>
							{/each}
						</ul>
					{/if}
				</div>

				<div>
					<h3 class="mb-2 text-xs font-semibold tracking-wide text-zinc-400 uppercase">
						You Might Like From {data.comparison.actorB.displayName}
					</h3>
					{#if data.comparison.recommendationsForA.length === 0}
						<p class="text-xs text-zinc-500">No new artist picks found in this window.</p>
					{:else}
						<ul
							class="divide-y divide-zinc-800 rounded-lg border border-zinc-800 bg-zinc-950/50 text-xs"
						>
							{#each data.comparison.recommendationsForA as rec (rec.artistName)}
								<li class="flex items-center justify-between px-3 py-2">
									<div class="min-w-0">
										<p class="truncate font-medium text-zinc-200">{rec.artistName}</p>
										{#if rec.sampleAlbum}
											<p class="truncate text-[11px] text-zinc-500">{rec.sampleAlbum}</p>
										{/if}
									</div>
									<span class="ml-2 shrink-0 font-mono text-[11px] text-teal-400">
										{rec.playsB}x
									</span>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			</div>

			{#if data.comparison.sharedAlbums.length > 0}
				<div class="mt-6">
					<h3 class="mb-2 text-xs font-semibold tracking-wide text-zinc-400 uppercase">
						Shared Albums
					</h3>
					<div class="grid gap-3 sm:grid-cols-3">
						{#each data.comparison.sharedAlbums as alb (`${alb.artistName}::${alb.albumName}`)}
							<div class="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-xs">
								<p class="truncate font-medium text-zinc-100">{alb.albumName}</p>
								<p class="truncate text-[11px] text-zinc-400">{alb.artistName}</p>
								<p class="mt-1 font-mono text-[11px] text-teal-400">
									{alb.playsA} / {alb.playsB} plays
								</p>
							</div>
						{/each}
					</div>
				</div>
			{/if}
		</section>
	{/if}
</main>
