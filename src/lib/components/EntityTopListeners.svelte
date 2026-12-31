<script lang="ts">
	import { resolve } from '$app/paths';

	interface TopListenerItem {
		handle: string;
		username: string | null;
		display_name: string;
		avatar_url: string | null;
		plays: number;
	}

	interface Props {
		listeners: TopListenerItem[];
	}

	let { listeners }: Props = $props();
</script>

<section>
	<h3 class="fs-h2 mb-4">Top listeners</h3>
	{#if listeners.length === 0}
		<p class="fs-body text-[var(--fs-muted)]">No listeners in this period.</p>
	{:else}
		<ol class="fs-panel divide-y divide-[var(--fs-line)]">
			{#each listeners as listener (listener.handle)}
				<li class="flex items-center justify-between gap-3 px-4 py-3">
					<div class="flex min-w-0 items-center gap-3">
						{#if listener.avatar_url}
							<img
								src={listener.avatar_url}
								alt=""
								class="h-8 w-8 shrink-0 rounded-full object-cover"
							/>
						{:else}
							<span
								aria-hidden="true"
								class="fs-meta inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/18 font-semibold text-[var(--fs-accent)]"
							>
								{(listener.display_name || listener.handle).slice(0, 1).toUpperCase()}
							</span>
						{/if}
						<div class="min-w-0">
							{#if listener.username}
								<a
									href={resolve('/users/[identifier]', { identifier: listener.username })}
									class="fs-body fs-link block truncate"
								>
									{listener.display_name}
								</a>
							{:else}
								<p class="fs-body truncate font-medium text-[var(--fs-ink)]">
									{listener.display_name}
								</p>
							{/if}
							<p class="fs-meta truncate text-[var(--fs-muted)]">{listener.handle}</p>
						</div>
					</div>
					<span class="fs-meta fs-tabular shrink-0 font-semibold text-[var(--fs-accent)]">
						{listener.plays.toLocaleString()}
					</span>
				</li>
			{/each}
		</ol>
	{/if}
</section>
