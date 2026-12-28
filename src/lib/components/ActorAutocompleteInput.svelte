<script lang="ts">
	interface ActorSuggestion {
		username: string | null;
		handle: string;
		display_name: string;
		avatar_url: string | null;
	}

	interface Props {
		id: string;
		name: string;
		value?: string;
		required?: boolean;
		placeholder?: string;
		describedBy?: string;
		invalid?: boolean | 'true';
	}

	let {
		id,
		name,
		value = '',
		required = false,
		placeholder = '',
		describedBy = undefined,
		invalid = false
	}: Props = $props();

	let currentValue = $derived(value);
	let suggestions = $state<ActorSuggestion[]>([]);
	let open = $state(false);
	let activeIdx = $state(-1);
	let wrapperEl = $state<HTMLDivElement | null>(null);
	let inputEl = $state<HTMLInputElement | null>(null);

	let seq = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let controller: AbortController | null = null;

	function scheduleSuggest(q: string) {
		if (timer) clearTimeout(timer);
		if (controller) controller.abort();
		const trimmed = q.trim();
		if (!trimmed) {
			suggestions = [];
			open = false;
			activeIdx = -1;
			return;
		}
		const mySeq = ++seq;
		timer = setTimeout(() => {
			void (async () => {
				controller = new AbortController();
				try {
					const res = await fetch(
						`/api/v1/search?type=actors&limit=6&q=${encodeURIComponent(trimmed)}`,
						{ signal: controller.signal }
					);
					if (!res.ok) return;
					const body = (await res.json()) as { actors?: ActorSuggestion[] };
					if (mySeq !== seq || controller.signal.aborted) return;
					suggestions = Array.isArray(body.actors) ? body.actors : [];
					open = suggestions.length > 0;
					activeIdx = -1;
				} catch {
					// Ignore network/abort errors; keep manual text input usable
				}
			})();
		}, 200);
	}

	function selectSuggestion(item: ActorSuggestion) {
		currentValue = item.username || item.handle;
		open = false;
		activeIdx = -1;
		inputEl?.focus();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (!open || suggestions.length === 0) return;
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			activeIdx = (activeIdx + 1) % suggestions.length;
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			activeIdx = activeIdx <= 0 ? suggestions.length - 1 : activeIdx - 1;
		} else if (e.key === 'Escape') {
			e.preventDefault();
			open = false;
			activeIdx = -1;
		} else if (e.key === 'Enter' && activeIdx >= 0 && activeIdx < suggestions.length) {
			e.preventDefault();
			selectSuggestion(suggestions[activeIdx]);
		} else if (e.key === 'Tab') {
			open = false;
		}
	}

	function handlePointerDown(e: PointerEvent) {
		if (open && wrapperEl && e.target instanceof Node && !wrapperEl.contains(e.target)) {
			open = false;
		}
	}

	let listboxId = $derived(`${id}-suggestions`);
	let activeOptId = $derived(
		activeIdx >= 0 && activeIdx < suggestions.length ? `${id}-opt-${activeIdx}` : undefined
	);
</script>

<svelte:window onpointerdown={handlePointerDown} />

<div bind:this={wrapperEl} class="relative">
	<input
		bind:this={inputEl}
		{id}
		{name}
		type="text"
		role="combobox"
		aria-autocomplete="list"
		aria-expanded={open}
		aria-controls={listboxId}
		aria-activedescendant={open ? activeOptId : undefined}
		{required}
		autocomplete="off"
		bind:value={currentValue}
		aria-describedby={describedBy}
		aria-invalid={invalid ? 'true' : undefined}
		{placeholder}
		oninput={(e) => scheduleSuggest(e.currentTarget.value)}
		onkeydown={handleKeydown}
		class="fs-input w-full"
	/>

	{#if open && suggestions.length > 0}
		<ul
			id={listboxId}
			role="listbox"
			aria-label="Matching listeners"
			class="fs-panel absolute right-0 left-0 z-40 mt-1.5 max-h-60 overflow-y-auto bg-[var(--fs-surface)] p-1.5 shadow-2xl"
		>
			{#each suggestions as item, idx (item.handle)}
				<li role="presentation">
					<button
						id={`${id}-opt-${idx}`}
						type="button"
						role="option"
						aria-selected={activeIdx === idx}
						onclick={() => selectSuggestion(item)}
						class="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left {activeIdx ===
						idx
							? 'bg-[var(--fs-surface-raised)] ring-1 ring-[var(--fs-accent)]'
							: 'hover:bg-[var(--fs-surface-raised)]'}"
					>
						<span class="fs-meta truncate font-medium text-[var(--fs-ink)]">
							{item.display_name || item.handle}
						</span>
						<span class="truncate text-xs text-[var(--fs-muted)]">{item.handle}</span>
					</button>
				</li>
			{/each}
		</ul>
	{/if}
</div>
