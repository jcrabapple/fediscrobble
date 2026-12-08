<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let generatedToken = $state<string | null>(null);
	let generating = $state(false);
	let tokenError = $state<string | null>(null);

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
</script>

<svelte:head>
	<title>FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-3xl px-6 py-12 text-zinc-100">
	<header class="mb-10 flex items-center justify-between border-b border-zinc-800 pb-6">
		<div>
			<h1 class="text-2xl font-semibold tracking-tight text-teal-400">FediScrobble</h1>
			<p class="mt-1 text-sm text-zinc-400">
				Federated music scrobbling for the Fediverse (fediscrobble.snakepit.us)
			</p>
		</div>
		{#if data.user}
			<form method="POST" action="/auth/logout">
				<button
					type="submit"
					class="rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
				>
					Sign out
				</button>
			</form>
		{/if}
	</header>

	{#if data.user}
		<section class="rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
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
					<p class="text-xs text-zinc-500">Signed in via {data.user.instanceDomain}</p>
				</div>
			</div>

			<div class="mt-6 border-t border-zinc-800 pt-5">
				<h3 class="text-sm font-medium text-zinc-200">Scrobble API Token (ListenBrainz v1)</h3>
				<p class="mt-1 text-xs text-zinc-400">
					Generate a token to connect Pano Scrobbler, Web Scrobbler, Plex, or Navidrome (Phase 1
					ingestion).
				</p>

				<div class="mt-3 flex items-center gap-3">
					<button
						type="button"
						onclick={rotateToken}
						disabled={generating}
						class="rounded-md bg-teal-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-teal-400 disabled:opacity-50"
					>
						{generating
							? 'Generating...'
							: data.user.hasScrobbleToken
								? 'Rotate Scrobble Token'
								: 'Generate Scrobble Token'}
					</button>
					<a
						href={resolve('/users/[identifier]', { identifier: data.user.username })}
						class="text-xs text-zinc-400 underline hover:text-zinc-200"
					>
						View public actor profile
					</a>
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
		<section class="rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
			<h2 class="text-lg font-medium">Sign in with Fediverse</h2>
			<p class="mt-1 text-sm text-zinc-400">
				Enter your Mastodon, GoToSocial, or Sharkey handle to create your FediScrobble companion
				actor.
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

	<section class="mt-10">
		<h2 class="text-sm font-medium tracking-wide text-zinc-400 uppercase">
			Listeners on this node
		</h2>
		{#if data.recentUsers.length === 0}
			<p class="mt-3 text-sm text-zinc-500">No listeners connected yet.</p>
		{:else}
			<ul class="mt-3 grid gap-3 sm:grid-cols-2">
				{#each data.recentUsers as listener (listener.username)}
					<li>
						<a
							href={resolve('/users/[identifier]', { identifier: listener.username })}
							class="flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 hover:border-zinc-700"
						>
							{#if listener.avatarUrl}
								<img
									src={listener.avatarUrl}
									alt={listener.displayName}
									class="h-9 w-9 rounded-full object-cover"
								/>
							{/if}
							<div class="min-w-0">
								<p class="truncate text-sm font-medium text-zinc-100">{listener.displayName}</p>
								<p class="truncate text-xs text-zinc-400">{listener.handle}</p>
							</div>
						</a>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</main>
