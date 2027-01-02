<script lang="ts">
	interface Props {
		src?: string | null;
		alt?: string;
		seed?: string;
		sizeClass?: string;
		roundedClass?: string;
		spinning?: boolean;
		priority?: boolean;
		width?: number;
		height?: number;
	}

	let {
		src = null,
		alt = '',
		seed = 'FediScrobble',
		sizeClass = 'h-12 w-12',
		roundedClass = 'rounded-lg',
		spinning = false,
		priority = false,
		width,
		height
	}: Props = $props();

	let failedSrc = $state<string | null>(null);

	const LABEL_PALETTES = [
		['#2ee5b5', '#0e7c61'],
		['#ff8a5b', '#b8421b'],
		['#f7c95c', '#a87510'],
		['#6aa9ff', '#2656a8'],
		['#f274a6', '#9b2c5b']
	] as const;

	let palette = $derived.by(() => {
		let hash = 0;
		for (let i = 0; i < seed.length; i++) {
			hash = (hash * 31 + seed.charCodeAt(i)) | 0;
		}
		return LABEL_PALETTES[Math.abs(hash) % LABEL_PALETTES.length];
	});
</script>

<div class="fs-sleeve relative shrink-0 select-none {sizeClass} {roundedClass}">
	{#if src && failedSrc !== src}
		<img
			{src}
			{alt}
			{width}
			{height}
			loading={priority ? 'eager' : 'lazy'}
			decoding={priority ? 'sync' : 'async'}
			fetchpriority={priority ? 'high' : undefined}
			onerror={() => {
				failedSrc = src;
			}}
			class="h-full w-full object-cover {roundedClass}"
		/>
	{:else}
		<div
			class="flex h-full w-full items-center justify-center bg-[#10151f] p-1.5 {roundedClass}"
			aria-hidden={alt ? undefined : 'true'}
		>
			<svg
				viewBox="0 0 64 64"
				class="h-full w-full {spinning ? 'fs-vinyl-spin' : ''}"
				role={alt ? 'img' : 'presentation'}
				aria-label={alt || undefined}
			>
				<circle cx="32" cy="32" r="29" fill="#0b0e13" stroke="#273245" stroke-width="1.5" />
				<circle cx="32" cy="32" r="23" fill="none" stroke="#1b2332" stroke-width="1.2" />
				<circle cx="32" cy="32" r="18" fill="none" stroke="#1b2332" stroke-width="1.2" />
				<path
					d="M 15 26 A 18 18 0 0 1 26 15"
					fill="none"
					stroke={palette[0]}
					stroke-opacity="0.38"
					stroke-width="2"
					stroke-linecap="round"
				/>
				<circle cx="32" cy="32" r="11" fill={palette[0]} />
				<circle cx="32" cy="32" r="7.5" fill={palette[1]} fill-opacity="0.35" />
				<circle cx="32" cy="32" r="2.8" fill="#0b0e13" />
			</svg>
		</div>
	{/if}
</div>
