<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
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

	function extractLocalUsername(uri: string, isLocal: boolean): string | null {
		if (!isLocal) return null;
		const match = uri.match(/\/users\/([^/?#]+)$/);
		return match?.[1] ? decodeURIComponent(match[1]) : null;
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
			followMsg = `Followed ${body.targetHandle} (${body.state}).`;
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
			relayMsg = `Subscribed to ${body.relayUri}.`;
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
			atprotoMsg = `Pulled ${body.imported ?? 0} plays from ${body.friendHandle} into your room.`;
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
	<title>Listening room · FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-8">
		<div class="flex flex-wrap items-baseline justify-between gap-3">
			<div>
				<h1 class="fs-display">Listening room</h1>
				<p class="fs-body mt-2 text-[var(--fs-muted)]">
					Everyone in your circle who has a record on the turntable right now.
				</p>
			</div>
			<p class="fs-body fs-tabular font-semibold text-[var(--fs-accent)]">
				{data.feed.listeningRoom.length} spinning now
			</p>
		</div>

		{#if data.feed.listeningRoom.length === 0}
			<p class="fs-body mt-6 border-t border-[var(--fs-line)] pt-5 text-[var(--fs-muted)]">
				Quiet in the room right this moment. Recent spins from everyone you follow appear below.
			</p>
		{:else}
			<div
				class="mt-6 grid gap-5 border-t border-[var(--fs-line)] pt-6 sm:grid-cols-2 lg:grid-cols-3"
			>
				{#each data.feed.listeningRoom as item (item.actorId)}
					{@const localUser = extractLocalUsername(item.uri, item.isLocal)}
					<div class="flex items-center gap-4">
						<AlbumArt
							src={item.coverUrl}
							alt={item.albumName || item.trackName}
							seed={`${item.artistName}:${item.albumName || item.trackName}`}
							sizeClass="h-14 w-14"
							spinning={true}
						/>
						<div class="min-w-0">
							<div class="flex items-center gap-1.5">
								<span class="inline-flex items-end gap-0.5" aria-hidden="true">
									<span class="fs-eq-bar"></span>
									<span class="fs-eq-bar"></span>
									<span class="fs-eq-bar"></span>
								</span>
								<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">{item.trackName}</p>
							</div>
							<p class="fs-meta truncate text-[var(--fs-muted)]">{item.artistName}</p>
							{#if localUser}
								<a
									href={resolve('/users/[identifier]', { identifier: localUser })}
									class="fs-meta inline-block max-w-full truncate font-medium text-[var(--fs-accent)] hover:underline"
								>
									{item.displayName || item.handle}
								</a>
							{:else}
								<p class="fs-meta truncate text-[var(--fs-accent)]">
									{item.displayName || item.handle}
								</p>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</section>

	<div class="mt-10 grid gap-10 lg:grid-cols-12">
		<section class="lg:col-span-7">
			<h2 class="fs-h2 mb-4">Recent spins from friends</h2>
			{#if data.feed.recentPlays.length === 0}
				<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">
					Follow listeners on this node or other federated music servers to fill your room feed.
				</div>
			{:else}
				<ul class="fs-panel divide-y divide-[var(--fs-line)]">
					{#each data.feed.recentPlays as play (play.id)}
						{@const localUser = extractLocalUsername(play.actorUri, play.isLocal)}
						<li class="flex items-center justify-between gap-3.5 px-4 py-3.5">
							<div class="flex min-w-0 items-center gap-3.5">
								<AlbumArt
									src={play.coverUrl}
									alt={play.albumName || play.trackName}
									seed={`${play.artistName}:${play.albumName || play.trackName}`}
									sizeClass="h-11 w-11"
								/>
								<div class="min-w-0">
									<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
										{play.trackName}
									</p>
									<p class="fs-meta truncate text-[var(--fs-muted)]">
										{play.artistName}
										{#if play.albumName}
											<span> · {play.albumName}</span>
										{/if}
									</p>
									<p class="fs-meta truncate">
										{#if localUser}
											<a
												href={resolve('/users/[identifier]', { identifier: localUser })}
												class="font-medium text-[var(--fs-accent)] hover:underline"
											>
												{play.actorDisplayName || play.actorHandle}
											</a>
										{:else}
											<span class="text-[var(--fs-accent)]">
												{play.actorDisplayName || play.actorHandle}
											</span>
										{/if}
										{#if play.visibility !== 'public'}
											<span class="text-[var(--fs-muted)]"> · {play.visibility}</span>
										{/if}
									</p>
								</div>
							</div>
							<span class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)]">
								{formatTimeAgo(play.listenedAt)}
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<aside class="space-y-8 lg:col-span-5">
			<section class="fs-panel p-5">
				<h2 class="fs-h2">Follow a listener</h2>
				<p class="fs-meta mt-1 text-[var(--fs-muted)]">
					Enter a local username or federated handle such as <code>@alice@scrobble.example</code>.
				</p>
				<form onsubmit={submitFollow} class="mt-4 flex gap-2.5">
					<input
						type="text"
						bind:value={followInput}
						placeholder="@friend@scrobble.example"
						class="fs-input min-w-0 flex-1"
					/>
					<button type="submit" disabled={followLoading} class="fs-btn-primary shrink-0">
						Follow
					</button>
				</form>
				{#if followMsg}
					<p class="fs-meta mt-2.5 text-[var(--fs-accent)]">{followMsg}</p>
				{/if}

				{#if data.feed.following.length > 0}
					<ul class="mt-5 divide-y divide-[var(--fs-line)] border-t border-[var(--fs-line)]">
						{#each data.feed.following as f (f.followId)}
							{@const localUser = extractLocalUsername(f.uri, f.isLocal)}
							<li class="flex items-center justify-between gap-3 py-2.5">
								<div class="min-w-0">
									{#if localUser}
										<a
											href={resolve('/users/[identifier]', { identifier: localUser })}
											class="fs-body block truncate font-medium text-[var(--fs-ink)] hover:text-[var(--fs-accent)] hover:underline"
										>
											{f.displayName || f.handle}
										</a>
									{:else}
										<p class="fs-body truncate font-medium text-[var(--fs-ink)]">
											{f.displayName || f.handle}
										</p>
									{/if}
									<p class="fs-meta truncate text-[var(--fs-muted)]">
										{f.handle} · {f.state}
									</p>
								</div>
								<button
									type="button"
									onclick={() => unfollow(f.followId)}
									class="fs-meta shrink-0 text-[var(--fs-muted)] hover:text-[var(--fs-danger)]"
								>
									Unfollow
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</section>

			<section class="fs-panel p-5">
				<h2 class="fs-h2">Follow a Bluesky or teal.fm friend</h2>
				<p class="fs-meta mt-1 text-[var(--fs-muted)]">
					Pull public <code>fm.teal.feed.play</code> records from any ATProto handle straight into your
					listening room.
				</p>
				<form onsubmit={pullAtProtoFriend} class="mt-4 flex gap-2.5">
					<input
						type="text"
						bind:value={atprotoFriendInput}
						placeholder="alice.bsky.social"
						class="fs-input min-w-0 flex-1"
					/>
					<button type="submit" disabled={atprotoLoading} class="fs-btn-ghost shrink-0">
						Pull plays
					</button>
				</form>
				{#if atprotoMsg}
					<p class="fs-meta mt-2.5 text-[var(--fs-accent)]">{atprotoMsg}</p>
				{/if}
			</section>

			<section class="fs-panel p-5">
				<h2 class="fs-h2">Music relays</h2>
				<p class="fs-meta mt-1 text-[var(--fs-muted)]">
					Syndicate public ActivityPub <code>Listen</code> activities into the club feed and weekly charts.
				</p>
				{#if data.user.isAdmin}
					<form onsubmit={submitRelay} class="mt-4 flex gap-2.5">
						<input
							type="url"
							bind:value={relayInput}
							placeholder="https://relay.example/actor"
							class="fs-input min-w-0 flex-1"
						/>
						<button type="submit" disabled={relayLoading} class="fs-btn-ghost shrink-0">
							Subscribe
						</button>
					</form>
				{:else}
					<p class="fs-meta mt-3 text-[var(--fs-muted)]">
						Instance administrators manage active relay subscriptions for this node.
					</p>
				{/if}
				{#if relayMsg}
					<p class="fs-meta mt-2.5 text-[var(--fs-accent)]">{relayMsg}</p>
				{/if}

				{#if data.feed.relays.length > 0}
					<ul class="mt-4 divide-y divide-[var(--fs-line)] border-t border-[var(--fs-line)]">
						{#each data.feed.relays as r (r.id)}
							<li class="fs-meta flex items-center justify-between gap-2 py-2.5">
								<span class="truncate text-[var(--fs-ink)]">{r.relayUri}</span>
								{#if data.user.isAdmin}
									<button
										type="button"
										onclick={() => removeRelay(r.id)}
										class="shrink-0 text-[var(--fs-muted)] hover:text-[var(--fs-danger)]"
									>
										Remove
									</button>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		</aside>
	</div>
</main>
