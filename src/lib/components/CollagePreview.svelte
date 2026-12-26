<script lang="ts">
	interface Props {
		src: string;
		alt: string;
		width?: number;
		height?: number;
		class?: string;
	}

	let { src, alt, width = 900, height = 900, class: className = '' }: Props = $props();

	let retryState = $state<{ src: string; count: number }>({ src: '', count: 0 });
	let retryCount = $derived(retryState.src === src ? retryState.count : 0);
	let effectiveSrc = $derived(
		retryCount > 0 ? `${src}${src.includes('?') ? '&' : '?'}retry=${retryCount}` : src
	);

	let loadedSrc = $state<string | null>(null);
	let failedSrc = $state<string | null>(null);
	let imgEl = $state<HTMLImageElement | null>(null);

	let hasError = $derived(failedSrc === effectiveSrc);
	let isLoading = $derived(loadedSrc !== effectiveSrc && !hasError);

	$effect(() => {
		const currentSrc = effectiveSrc;
		const el = imgEl;
		if (el && el.complete && el.naturalWidth > 0) {
			loadedSrc = currentSrc;
			if (failedSrc === currentSrc) {
				failedSrc = null;
			}
		}
	});

	function handleLoad(targetSrc: string) {
		loadedSrc = targetSrc;
		if (failedSrc === targetSrc) {
			failedSrc = null;
		}
	}

	function handleError(targetSrc: string) {
		failedSrc = targetSrc;
	}

	function handleRetry() {
		failedSrc = null;
		retryState = { src, count: retryCount + 1 };
	}
</script>

<div
	class="relative aspect-square w-full overflow-hidden rounded-xl border border-[var(--fs-line)] bg-[#090c11] {className}"
>
	{#if !hasError}
		{#key effectiveSrc}
			<img
				bind:this={imgEl}
				src={effectiveSrc}
				{alt}
				{width}
				{height}
				loading="lazy"
				decoding="async"
				onload={() => handleLoad(effectiveSrc)}
				onerror={() => handleError(effectiveSrc)}
				class="h-full w-full object-contain transition-opacity duration-200 {isLoading
					? 'opacity-0'
					: 'opacity-100'}"
			/>
		{/key}
	{/if}

	{#if isLoading}
		<div
			role="status"
			aria-live="polite"
			class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[var(--fs-surface)]/80 backdrop-blur-[2px]"
		>
			<span
				aria-hidden="true"
				class="h-6 w-6 animate-spin rounded-full border-2 border-[var(--fs-line)] border-t-[var(--fs-accent)]"
			></span>
			<span class="fs-meta font-medium text-[var(--fs-muted)]">Rendering collage…</span>
		</div>
	{/if}

	{#if hasError}
		<div
			role="alert"
			class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--fs-surface)] p-6 text-center"
		>
			<p class="fs-body font-semibold text-[var(--fs-ink)]">Couldn't load collage preview</p>
			<p class="fs-meta max-w-[30ch] [text-wrap:pretty] text-[var(--fs-muted)]">
				The album collage failed to render. Try loading it again.
			</p>
			<button type="button" onclick={handleRetry} class="fs-btn-ghost min-h-9">Retry</button>
		</div>
	{/if}
</div>
