<script lang="ts">
	import { onDestroy } from 'svelte';

	let {
		entityType,
		artist,
		album = null,
		track = null,
		initialTags = [],
		visibility = 'public',
		signedIn = false
	}: {
		entityType: 'artist' | 'album' | 'track';
		artist: string;
		album?: string | null;
		track?: string | null;
		initialTags?: string[];
		visibility?: 'public' | 'unlisted' | 'followers';
		signedIn?: boolean;
	} = $props();

	let tags = $state<string[]>([]);
	let draft = $state('');
	let selectedVisibility = $state<'public' | 'unlisted' | 'followers'>('public');
	let busy = $state(false);
	let errorMessage = $state<string | null>(null);
	let statusMessage = $state<string | null>(null);

	let statusTimer: ReturnType<typeof setTimeout> | null = null;
	onDestroy(() => {
		if (statusTimer) clearTimeout(statusTimer);
	});

	$effect(() => {
		tags = [...initialTags];
		selectedVisibility = visibility;
	});

	function flash(message: string) {
		statusMessage = message;
		if (statusTimer) clearTimeout(statusTimer);
		statusTimer = setTimeout(() => {
			statusMessage = null;
		}, 2500);
	}

	async function addTags() {
		const incoming = draft
			.split(',')
			.map((t) => t.trim())
			.filter(Boolean);
		if (incoming.length === 0 || busy) return;
		busy = true;
		errorMessage = null;
		try {
			const res = await fetch('/api/tags', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					entity_type: entityType,
					artist,
					album,
					track,
					tags: incoming,
					visibility: selectedVisibility
				})
			});
			const body = (await res.json()) as { tags?: string[]; error?: string };
			if (!res.ok) {
				errorMessage = body.error ?? 'Could not add tags.';
			} else {
				tags = body.tags ?? tags;
				draft = '';
				flash('Tags saved.');
			}
		} catch {
			errorMessage = 'Network error while saving tags.';
		} finally {
			busy = false;
		}
	}

	async function removeTag(tag: string) {
		if (busy) return;
		busy = true;
		errorMessage = null;
		try {
			const res = await fetch('/api/tags', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ entity_type: entityType, artist, album, track, tag })
			});
			const body = (await res.json()) as { tags?: string[]; error?: string };
			if (!res.ok) {
				errorMessage = body.error ?? 'Could not remove tag.';
			} else {
				tags = body.tags ?? tags;
				flash('Tag removed.');
			}
		} catch {
			errorMessage = 'Network error while removing tag.';
		} finally {
			busy = false;
		}
	}
</script>

<section class="fs-panel p-5" aria-label="Personal tags">
	<h2 class="fs-h2 text-lg">Tags</h2>

	{#if tags.length > 0}
		<ul class="mt-3 flex flex-wrap gap-2">
			{#each tags as tag (tag)}
				<li class="fs-pill inline-flex items-center gap-1.5">
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a href={`/tag/${encodeURIComponent(tag.toLowerCase().replace(/\s+/g, '-'))}`}>
						{tag}
					</a>
					{#if signedIn}
						<button
							type="button"
							class="ml-1 rounded px-1 text-[var(--fs-muted)] hover:text-[var(--fs-danger)]"
							aria-label={`Remove tag ${tag}`}
							disabled={busy}
							onclick={() => removeTag(tag)}
						>
							×
						</button>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p class="fs-meta mt-2 text-[var(--fs-muted)]">No personal tags yet.</p>
	{/if}

	{#if signedIn}
		<form
			class="mt-4 flex flex-wrap items-end gap-2"
			onsubmit={(event) => {
				event.preventDefault();
				void addTags();
			}}
		>
			<label class="sr-only" for={`tag-input-${entityType}-${artist}`}>Add tags</label>
			<input
				id={`tag-input-${entityType}-${artist}`}
				type="text"
				bind:value={draft}
				maxlength="200"
				placeholder="Add tags, comma separated"
				class="fs-input min-w-[200px] flex-1"
			/>
			<label class="sr-only" for={`tag-vis-${entityType}-${artist}`}>Tag visibility</label>
			<select
				id={`tag-vis-${entityType}-${artist}`}
				bind:value={selectedVisibility}
				class="fs-input"
			>
				<option value="public">Public</option>
				<option value="unlisted">Unlisted</option>
				<option value="followers">Followers</option>
			</select>
			<button type="submit" class="fs-btn-primary min-h-11" disabled={busy}>
				{busy ? 'Saving…' : 'Add tags'}
			</button>
		</form>
	{/if}

	{#if errorMessage}
		<p class="fs-meta mt-2 text-[var(--fs-danger)]" role="alert">{errorMessage}</p>
	{/if}
	{#if statusMessage}
		<p class="fs-meta mt-2 text-[var(--fs-muted)]" role="status">{statusMessage}</p>
	{/if}
</section>
