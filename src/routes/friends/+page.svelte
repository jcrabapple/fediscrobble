<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let followInput = $state('');
	let followLoading = $state(false);
	let followMsg = $state<string | null>(null);

	let relayInput = $state('');
	let relayLoading = $state(false);
	let relayMsg = $state<string | null>(null);

	let atprotoFriendInput = $state('');
	let atprotoLoading = $state(false);
	let atprotoMsg = $state<string | null>(null);

	function formatTimeAgo(dateVal: Date | string): string {
		const date = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
		const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
		if (diffSec < 60) return 'just now';
		if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
		if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
		return `${Math.floor(diffSec / 86400)}d ago`;
	}

	async function submitFollow(e: SubmitEvent) {
		e.preventDefault();
		if (!followInput.trim()) return;
		followLoading = true;
		followMsg = null;
		try {
			const res = await fetch('/api/follows', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ target: followInput.trim() })
			});
			const body = (await res.json()) as {
				targetHandle?: string;
				state?: string;
				message?: string;
			};
			if (!res.ok) {
				followMsg = body.message || `Follow failed (${res.status})`;
				return;
			}
			followMsg = `Followed ${body.targetHandle} (${body.state})`;
			followInput = '';
			await invalidateAll();
		} catch (err) {
			followMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			followLoading = false;
		}
	}

	async function unfollow(followId: string) {
		await fetch('/api/follows', {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ followId })
		});
		await invalidateAll();
	}

	async function submitRelay(e: SubmitEvent) {
		e.preventDefault();
		if (!relayInput.trim()) return;
		relayLoading = true;
		relayMsg = null;
		try {
			const res = await fetch('/api/relays', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ relayUri: relayInput.trim() })
			});
			const body = (await res.json()) as { relayUri?: string; message?: string };
			if (!res.ok) {
				relayMsg = body.message || `Relay failed (${res.status})`;
				return;
			}
			relayMsg = `Subscribed to ${body.relayUri}`;
			relayInput = '';
			await invalidateAll();
		} catch (err) {
			relayMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			relayLoading = false;
		}
	}

	async function removeRelay(id: string) {
		await fetch('/api/relays', {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id })
		});
		await invalidateAll();
	}

	async function pullAtProtoFriend(e: SubmitEvent) {
		e.preventDefault();
		if (!atprotoFriendInput.trim()) return;
		atprotoLoading = true;
		atprotoMsg = null;
		try {
			const res = await fetch('/api/mirrors/atproto/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ friendHandle: atprotoFriendInput.trim() })
			});
			const body = (await res.json()) as {
				friendHandle?: string;
				imported?: number;
				message?: string;
			};
			if (!res.ok) {
				atprotoMsg = body.message || `ATProto pull failed (${res.status})`;
				return;
			}
			atprotoMsg = `Pulled ${body.imported ?? 0} plays from ${body.friendHandle} into your Listening Room!`;
			atprotoFriendInput = '';
			await invalidateAll();
		} catch (err) {
			atprotoMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			atprotoLoading = false;
		}
	}
</script>

<svelte:head>
	<title>Listening Room — FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-5xl px-6 py-10 text-zinc-100">
	<div class="mb-6 flex items-center justify-between">
		<a href={resolve('/')} class="text-xs text-zinc-400 hover:text-zinc-200">
			&larr; Home &amp; Leaderboards
		</a>
		<a
			href={resolve('/users/[identifier]', { identifier: data.user.username })}
			class="text-xs text-teal-400 hover:underline"
		>
			{data.user.handle}
		</a>
	</div>

	<section class="rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
		<div class="flex items-center justify-between">
			<div>
				<h1 class="text-lg font-semibold text-teal-400">Live Listening Room</h1>
				<p class="text-xs text-zinc-400">Everyone you follow who is spinning a track right now.</p>
			</div>
			<span class="rounded-full bg-teal-500/15 px-2.5 py-0.5 text-xs font-medium text-teal-300">
				{data.feed.listeningRoom.length} live
			</span>
		</div>

		{#if data.feed.listeningRoom.length === 0}
			<p class="mt-4 text-sm text-zinc-500">
				Nobody in your circle is playing music right this second.
			</p>
		{:else}
			<div class="mt-4 grid gap-3 sm:grid-cols-2 md:grid-cols-3">
				{#each data.feed.listeningRoom as item (item.actorId)}
					<div
						class="flex items-center gap-3 rounded-lg border border-teal-500/30 bg-zinc-950/70 p-3"
					>
						{#if item.coverUrl}
							<img
								src={item.coverUrl}
								alt={item.albumName || item.trackName}
								class="h-12 w-12 shrink-0 rounded object-cover"
							/>
						{:else}
							<div
								class="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-teal-950 text-[10px] font-bold text-teal-400"
							>
								LIVE
							</div>
						{/if}
						<div class="min-w-0">
							<p class="truncate text-xs font-semibold text-zinc-100">{item.trackName}</p>
							<p class="truncate text-[11px] text-zinc-400">{item.artistName}</p>
							<p class="mt-0.5 truncate text-[11px] text-teal-400">
								{item.displayName || item.handle}
							</p>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</section>

	<div class="mt-8 grid gap-8 lg:grid-cols-12">
		<section class="lg:col-span-7">
			<h2 class="mb-3 text-sm font-semibold tracking-wide text-zinc-200 uppercase">
				Friends' Recent Listens
			</h2>
			{#if data.feed.recentPlays.length === 0}
				<p class="rounded-xl border border-zinc-800 bg-zinc-900/40 p-5 text-sm text-zinc-500">
					Follow friends on this node or other FediScrobble / Pleroma instances to see their plays
					here.
				</p>
			{:else}
				<ul class="divide-y divide-zinc-800 rounded-xl border border-zinc-800 bg-zinc-900/50">
					{#each data.feed.recentPlays as play (play.id)}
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
									<p class="truncate text-[11px] text-teal-400">
										{play.actorDisplayName || play.actorHandle}
										{#if play.visibility !== 'public'}
											<span class="ml-1 text-zinc-500">({play.visibility})</span>
										{/if}
									</p>
								</div>
							</div>
							<span class="shrink-0 text-xs text-zinc-500">{formatTimeAgo(play.listenedAt)}</span>
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<aside class="space-y-6 lg:col-span-5">
			<div class="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
				<h2 class="text-sm font-semibold text-zinc-200">Follow a Listener</h2>
				<p class="mt-1 text-xs text-zinc-400">
					Enter a local username or remote handle (<code>@alice@other.scrobble.site</code>).
				</p>
				<form onsubmit={submitFollow} class="mt-3 flex gap-2">
					<input
						type="text"
						bind:value={followInput}
						placeholder="@friend@scrobble.example"
						class="flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100"
					/>
					<button
						type="submit"
						disabled={followLoading}
						class="rounded-md bg-teal-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-teal-400 disabled:opacity-50"
					>
						Follow
					</button>
				</form>
				{#if followMsg}
					<p class="mt-2 text-xs text-teal-300">{followMsg}</p>
				{/if}

				{#if data.feed.following.length > 0}
					<ul class="mt-4 divide-y divide-zinc-800 text-xs">
						{#each data.feed.following as f (f.followId)}
							<li class="flex items-center justify-between py-2">
								<div class="min-w-0">
									<p class="truncate font-medium text-zinc-200">{f.displayName || f.handle}</p>
									<p class="truncate text-[11px] text-zinc-500">
										{f.handle} · {f.state}
									</p>
								</div>
								<button
									type="button"
									onclick={() => unfollow(f.followId)}
									class="ml-2 text-[11px] text-zinc-400 hover:text-rose-400"
								>
									Unfollow
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<div class="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
				<h2 class="text-sm font-semibold text-zinc-200">Pull Bluesky / teal.fm Friend</h2>
				<p class="mt-1 text-xs text-zinc-400">
					Pull public <code>fm.teal.feed.play</code> records from any ATProto handle into your Listening
					Room.
				</p>
				<form onsubmit={pullAtProtoFriend} class="mt-3 flex gap-2">
					<input
						type="text"
						bind:value={atprotoFriendInput}
						placeholder="alice.bsky.social"
						class="flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100"
					/>
					<button
						type="submit"
						disabled={atprotoLoading}
						class="rounded-md border border-teal-500/50 px-3 py-1.5 text-xs font-semibold text-teal-300 hover:bg-teal-950/50 disabled:opacity-50"
					>
						Pull
					</button>
				</form>
				{#if atprotoMsg}
					<p class="mt-2 text-xs text-teal-300">{atprotoMsg}</p>
				{/if}
			</div>

			<div class="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
				<h2 class="text-sm font-semibold text-zinc-200">ActivityPub Music Relays</h2>
				<p class="mt-1 text-xs text-zinc-400">
					Subscribe to a Music Relay to syndicate public plays into the global "Just Played" ticker
					and leaderboards.
				</p>
				{#if data.user.isAdmin}
					<form onsubmit={submitRelay} class="mt-3 flex gap-2">
						<input
							type="url"
							bind:value={relayInput}
							placeholder="https://relay.example/actor"
							class="flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100"
						/>
						<button
							type="submit"
							disabled={relayLoading}
							class="rounded-md border border-teal-500/50 px-3 py-1.5 text-xs font-semibold text-teal-300 hover:bg-teal-950/50 disabled:opacity-50"
						>
							Add
						</button>
					</form>
				{:else}
					<p class="mt-2 text-[11px] text-zinc-500">
						Only instance admins can add or remove Music Relays.
					</p>
				{/if}
				{#if relayMsg}
					<p class="mt-2 text-xs text-teal-300">{relayMsg}</p>
				{/if}

				{#if data.feed.relays.length > 0}
					<ul class="mt-4 divide-y divide-zinc-800 text-xs">
						{#each data.feed.relays as r (r.id)}
							<li class="flex items-center justify-between gap-2 py-2">
								<span class="truncate text-zinc-300">{r.relayUri}</span>
								{#if data.user.isAdmin}
									<button
										type="button"
										onclick={() => removeRelay(r.id)}
										class="shrink-0 text-[11px] text-zinc-400 hover:text-rose-400"
									>
										Remove
									</button>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</aside>
	</div>
</main>
