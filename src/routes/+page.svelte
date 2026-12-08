<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let generatedToken = $state<string | null>(null);
	let generating = $state(false);
	let tokenError = $state<string | null>(null);
	let savingVis = $state(false);

	function formatTimeAgo(dateVal: Date | string): string {
		const date = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
		const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
		if (diffSec < 60) return 'just now';
		if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
		if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
		return `${Math.floor(diffSec / 86400)}d ago`;
	}

	async function rotateToken() {
		generating = true;
		tokenError = null;
		try {
			const res = await fetch('/api/settings/token', { method: 'POST' });
			if (!res.ok) {
				tokenError = `Failed to generate token (${res.status})`;
				return;
			}
			const body = (await res.json()) as { token: string };
			generatedToken = body.token;
		} catch (err) {
			tokenError = err instanceof Error ? err.message : 'Network error';
		} finally {
			generating = false;
		}
	}

	async function updateVisibility(visibility: string) {
		savingVis = true;
		try {
			await fetch('/api/settings/visibility', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ visibility })
			});
			await invalidateAll();
		} finally {
			savingVis = false;
		}
	}
</script>

<svelte:head>
	<title>FediScrobble — Federated Music Tracking</title>
</svelte:head>

<main class="mx-auto max-w-5xl px-6 py-10 text-zinc-100">
	<header
		class="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-6"
	>
		<div>
			<h1 class="text-2xl font-semibold tracking-tight text-teal-400">FediScrobble</h1>
			<p class="mt-1 text-sm text-zinc-400">Your music journey, federated across ActivityPub.</p>
		</div>
		<div class="flex items-center gap-3">
			<a
				href={resolve('/developers')}
				class="rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
			>
				Developers
			</a>
			<a
				href={resolve('/compare')}
				class="rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
			>
				Taste Match
			</a>
			{#if data.user}
				<a
					href={resolve('/friends')}
					class="rounded-md border border-teal-500/40 bg-teal-950/30 px-3 py-1.5 text-xs font-medium text-teal-300 hover:bg-teal-950/60"
				>
					Listening Room
				</a>
				<a
					href={resolve('/users/[identifier]', { identifier: data.user.username })}
					class="rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
				>
					My Profile
				</a>
				<form method="POST" action="/auth/logout">
					<button
						type="submit"
						class="rounded-md border border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-400 hover:bg-zinc-900"
					>
						Sign out
					</button>
				</form>
			{/if}
		</div>
	</header>

	{#if data.user}
		<section class="mb-10 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
			<div class="flex flex-wrap items-center justify-between gap-4">
				<div class="flex items-center gap-4">
					{#if data.user.avatarUrl}
						<img
							src={data.user.avatarUrl}
							alt={data.user.displayName}
							class="h-12 w-12 rounded-full border border-zinc-700 object-cover"
						/>
					{/if}
					<div>
						<h2 class="text-lg font-medium">{data.user.displayName}</h2>
						<p class="text-sm text-teal-400">{data.user.handle}</p>
						<p class="text-xs text-zinc-500">Connected via {data.user.instanceDomain}</p>
					</div>
				</div>

				<div class="flex items-center gap-2 text-xs">
					<label for="default-vis" class="text-zinc-400">Default scope:</label>
					<select
						id="default-vis"
						disabled={savingVis}
						value={data.user.defaultVisibility}
						onchange={(e) => updateVisibility(e.currentTarget.value)}
						class="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200"
					>
						<option value="public">Public (Relay + Leaderboards)</option>
						<option value="unlisted">Unlisted (Profile + Friends)</option>
						<option value="followers">Followers-only (Private Club)</option>
					</select>
				</div>
			</div>

			<div class="mt-5 border-t border-zinc-800 pt-4">
				<div class="flex flex-wrap items-center justify-between gap-3">
					<div>
						<h3 class="text-xs font-semibold tracking-wide text-zinc-300 uppercase">
							Universal Scrobble Setup
						</h3>
						<p class="mt-0.5 text-xs text-zinc-400">
							Works with Pano Scrobbler, Web Scrobbler, multi-scrobbler, Navidrome, and Plex.
						</p>
					</div>
					<button
						type="button"
						onclick={rotateToken}
						disabled={generating}
						class="rounded-md bg-teal-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-teal-400 disabled:opacity-50"
					>
						{generating
							? 'Generating...'
							: data.user.hasScrobbleToken
								? 'Rotate Scrobble Token'
								: 'Generate Scrobble Token'}
					</button>
				</div>

				{#if tokenError}
					<p class="mt-2 text-xs text-rose-400">{tokenError}</p>
				{/if}

				{#if generatedToken}
					<div class="mt-3 space-y-2 rounded-md border border-teal-500/40 bg-zinc-950 p-3">
						<p class="text-xs text-zinc-400">Copy this token now (it will not be shown again):</p>
						<code class="block font-mono text-xs break-all text-teal-300">{generatedToken}</code>
						<div class="border-t border-zinc-800 pt-2 text-[11px] text-zinc-400">
							<p>
								ListenBrainz API URL:
								<code class="text-zinc-200">https://fediscrobble.snakepit.us</code>
							</p>
							<p class="mt-1">
								Plex Webhook URL:
								<code class="break-all text-zinc-200">
									https://fediscrobble.snakepit.us/api/webhooks/plex?token={generatedToken}
								</code>
							</p>
						</div>
					</div>
				{/if}
			</div>
		</section>
	{:else}
		<section class="mb-10 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
			<h2 class="text-lg font-medium">Sign in with Fediverse</h2>
			<p class="mt-1 text-sm text-zinc-400">
				Use your existing Mastodon, GoToSocial, or Sharkey handle. Zero new passwords.
			</p>
			<form method="POST" action="/auth/login" class="mt-4 flex flex-col gap-3 sm:flex-row">
				<input
					type="text"
					name="handle"
					required
					placeholder="@you@mastodon.social"
					class="flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 placeholder-zinc-500 focus:border-teal-500 focus:outline-none"
				/>
				<button
					type="submit"
					class="rounded-md bg-teal-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-teal-400"
				>
					Continue
				</button>
			</form>
		</section>
	{/if}

	<div class="grid gap-8 lg:grid-cols-12">
		<section class="lg:col-span-5">
			<div class="mb-3 flex items-baseline justify-between">
				<h2 class="text-sm font-semibold tracking-wide text-zinc-200 uppercase">Just Played</h2>
				<span class="text-xs text-zinc-500">Everyone's public listens</span>
			</div>

			{#if data.discovery.justPlayed.length === 0}
				<p class="rounded-xl border border-zinc-800 bg-zinc-900/40 p-5 text-sm text-zinc-500">
					No public listens yet. Start scrobbling or connect a Music Relay!
				</p>
			{:else}
				<ul class="divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-zinc-900/50">
					{#each data.discovery.justPlayed as play (play.id)}
						<li class="flex items-center justify-between gap-3 px-4 py-3">
							<div class="flex min-w-0 items-center gap-3">
								{#if play.coverUrl}
									<img
										src={play.coverUrl}
										alt={play.albumName || play.trackName}
										class="h-10 w-10 shrink-0 rounded object-cover"
									/>
								{:else}
									<div class="h-10 w-10 shrink-0 rounded bg-zinc-800"></div>
								{/if}
								<div class="min-w-0">
									<p class="truncate text-sm font-medium text-zinc-100">{play.trackName}</p>
									<p class="truncate text-xs text-zinc-400">
										{play.artistName}
										{#if play.albumName}
											<span class="text-zinc-500"> · {play.albumName}</span>
										{/if}
									</p>
									<p class="truncate text-[11px] text-teal-400/90">
										{play.actorDisplayName || play.actorHandle}
									</p>
								</div>
							</div>
							<span class="shrink-0 text-[11px] text-zinc-500">
								{formatTimeAgo(play.listenedAt)}
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<section class="lg:col-span-7">
			<div class="mb-3 flex flex-wrap items-baseline justify-between gap-2">
				<h2 class="text-sm font-semibold tracking-wide text-zinc-200 uppercase">
					Weekly Leaderboard
				</h2>
				<span class="text-xs text-teal-400">
					{data.discovery.weeklySummary.totalListens} listens from
					{data.discovery.weeklySummary.totalListeners} people this week
				</span>
			</div>

			<div class="grid gap-4 sm:grid-cols-3">
				<div class="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
					<h3 class="mb-3 text-xs font-semibold text-zinc-400 uppercase">Top Listeners</h3>
					{#if data.discovery.topListeners.length === 0}
						<p class="text-xs text-zinc-500">No plays this week.</p>
					{:else}
						<ol class="space-y-2 text-xs">
							{#each data.discovery.topListeners as item, idx (item.actorId)}
								<li class="flex items-center justify-between gap-2">
									<span class="truncate text-zinc-200">
										<span class="mr-1.5 text-zinc-500">{idx + 1}.</span>{item.displayName ||
											item.handle}
									</span>
									<span class="shrink-0 font-mono text-zinc-400">{item.playCount}</span>
								</li>
							{/each}
						</ol>
					{/if}
				</div>

				<div class="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
					<h3 class="mb-3 text-xs font-semibold text-zinc-400 uppercase">Top Artists</h3>
					{#if data.discovery.topArtists.length === 0}
						<p class="text-xs text-zinc-500">No plays this week.</p>
					{:else}
						<ol class="space-y-2 text-xs">
							{#each data.discovery.topArtists as artist, idx (artist.artistName)}
								<li class="flex items-center justify-between gap-2">
									<span class="truncate text-zinc-200">
										<span class="mr-1.5 text-zinc-500">{idx + 1}.</span>{artist.artistName}
									</span>
									<span class="shrink-0 font-mono text-zinc-400">{artist.playCount}</span>
								</li>
							{/each}
						</ol>
					{/if}
				</div>

				<div class="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
					<h3 class="mb-3 text-xs font-semibold text-zinc-400 uppercase">Top Tracks</h3>
					{#if data.discovery.topTracks.length === 0}
						<p class="text-xs text-zinc-500">No plays this week.</p>
					{:else}
						<ol class="space-y-2 text-xs">
							{#each data.discovery.topTracks as track, idx (`${track.artistName}::${track.trackName}`)}
								<li class="flex items-center justify-between gap-2">
									<div class="min-w-0">
										<p class="truncate text-zinc-200">
											<span class="mr-1.5 text-zinc-500">{idx + 1}.</span>{track.trackName}
										</p>
										<p class="truncate pl-4 text-[11px] text-zinc-500">{track.artistName}</p>
									</div>
									<span class="shrink-0 font-mono text-zinc-400">{track.playCount}</span>
								</li>
							{/each}
						</ol>
					{/if}
				</div>
			</div>

			<div class="mt-8">
				<h3 class="text-xs font-semibold tracking-wide text-zinc-400 uppercase">
					Listeners on this node
				</h3>
				{#if data.recentUsers.length === 0}
					<p class="mt-2 text-xs text-zinc-500">No listeners connected yet.</p>
				{:else}
					<ul class="mt-3 grid gap-2.5 sm:grid-cols-2">
						{#each data.recentUsers as listener (listener.username)}
							<li>
								<a
									href={resolve('/users/[identifier]', { identifier: listener.username })}
									class="flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5 hover:border-zinc-700"
								>
									{#if listener.avatarUrl}
										<img
											src={listener.avatarUrl}
											alt={listener.displayName}
											class="h-8 w-8 rounded-full object-cover"
										/>
									{/if}
									<div class="min-w-0">
										<p class="truncate text-xs font-medium text-zinc-100">{listener.displayName}</p>
										<p class="truncate text-[11px] text-zinc-400">{listener.handle}</p>
									</div>
								</a>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</section>
	</div>
</main>
