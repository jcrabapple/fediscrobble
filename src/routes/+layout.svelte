<script lang="ts">
	import './layout.css';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
	let scrolled = $state(false);

	let pathname = $derived(page.url.pathname);
	let viewerProfilePath = $derived(
		data.viewer ? `/users/${encodeURIComponent(data.viewer.username)}` : null
	);
	let isViewerProfile = $derived(
		Boolean(
			data.viewer &&
			(pathname === viewerProfilePath ||
				pathname === `/@${encodeURIComponent(data.viewer.username)}`)
		)
	);
</script>

<svelte:window
	onscroll={() => {
		scrolled = window.scrollY > 12;
	}}
/>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

<div class="flex min-h-dvh flex-col text-[var(--fs-ink)] antialiased">
	<header
		class="sticky top-0 z-40 transition-colors duration-150 {scrolled
			? 'border-b border-[var(--fs-line)] bg-[#0b0e13]/92 backdrop-blur-md'
			: 'border-b border-transparent bg-transparent'}"
	>
		<div class="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
			<a href={resolve('/')} class="group flex shrink-0 items-center gap-2.5">
				<img
					src={favicon}
					alt=""
					class="h-8 w-8 transition-transform duration-200 group-hover:rotate-45"
				/>
				<span class="text-xl font-bold tracking-tight text-[var(--fs-ink)]">
					Fedi<span class="text-[var(--fs-accent)]">Scrobble</span>
				</span>
			</a>

			<nav aria-label="Primary" class="hidden items-center gap-7 md:flex">
				<a
					href={resolve('/')}
					aria-current={pathname === '/' ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Club
				</a>
				{#if data.viewer}
					<a
						href={resolve('/friends')}
						aria-current={pathname.startsWith('/friends') ? 'page' : undefined}
						class="fs-nav-link shrink-0"
					>
						Listening room
					</a>
				{/if}
				<a
					href={resolve('/compare')}
					aria-current={pathname.startsWith('/compare') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Taste match
				</a>
				<a
					href={resolve('/developers')}
					aria-current={pathname.startsWith('/developers') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Developers
				</a>
			</nav>

			<div class="flex shrink-0 items-center gap-2.5">
				{#if data.viewer}
					<a
						href={resolve('/users/[identifier]', { identifier: data.viewer.username })}
						aria-current={isViewerProfile ? 'page' : undefined}
						class="flex items-center gap-2 rounded-full border px-2.5 py-1 transition-colors duration-150 {isViewerProfile
							? 'border-[var(--fs-accent)] bg-[var(--fs-surface-raised)] text-[var(--fs-ink)]'
							: 'border-[var(--fs-control-border)] bg-[var(--fs-surface)] text-[var(--fs-ink)] hover:border-[#5b7196]'}"
					>
						{#if data.viewer.avatarUrl}
							<img src={data.viewer.avatarUrl} alt="" class="h-6 w-6 rounded-full object-cover" />
						{:else}
							<span
								class="fs-meta inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--fs-accent)]/20 font-semibold text-[var(--fs-accent)]"
							>
								{data.viewer.username.slice(0, 1).toUpperCase()}
							</span>
						{/if}
						<span class="fs-meta hidden max-w-32 truncate font-medium sm:inline">
							{data.viewer.username}
						</span>
					</a>
					<form method="POST" action="/auth/logout" class="hidden sm:block">
						<button type="submit" class="fs-btn-ghost">Sign out</button>
					</form>
				{:else if pathname !== '/'}
					<a href={resolve('/')} class="fs-btn-primary">Sign in</a>
				{/if}
			</div>
		</div>

		<nav
			aria-label="Primary mobile"
			class="flex items-center gap-6 overflow-x-auto border-t border-[var(--fs-line)]/70 px-4 py-1.5 md:hidden"
		>
			<a
				href={resolve('/')}
				aria-current={pathname === '/' ? 'page' : undefined}
				class="fs-nav-link shrink-0"
			>
				Club
			</a>
			{#if data.viewer}
				<a
					href={resolve('/friends')}
					aria-current={pathname.startsWith('/friends') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Listening room
				</a>
			{/if}
			<a
				href={resolve('/compare')}
				aria-current={pathname.startsWith('/compare') ? 'page' : undefined}
				class="fs-nav-link shrink-0"
			>
				Taste match
			</a>
			<a
				href={resolve('/developers')}
				aria-current={pathname.startsWith('/developers') ? 'page' : undefined}
				class="fs-nav-link shrink-0"
			>
				Developers
			</a>
		</nav>
	</header>

	<div class="flex-1">
		{@render children()}
	</div>

	<footer class="mt-16 border-t border-[var(--fs-line)] py-8">
		<div
			class="fs-meta mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 text-[var(--fs-muted)] sm:px-6"
		>
			<p>FediScrobble · Open music scrobbling across ActivityPub, ListenBrainz, and ATProto.</p>
			<div class="flex flex-wrap items-center gap-5">
				<a href={resolve('/developers')} class="hover:text-[var(--fs-ink)]">Client SDK</a>
				<a href={resolve('/compare')} class="hover:text-[var(--fs-ink)]">Taste match</a>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href="/.well-known/fediscrobble"
					target="_blank"
					rel="noopener noreferrer"
					class="hover:text-[var(--fs-ink)]"
				>
					Node discovery
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
				<a
					href="https://github.com/jcrabapple/fediscrobbler"
					target="_blank"
					rel="noopener noreferrer"
					class="hover:text-[var(--fs-ink)]"
				>
					GitHub
				</a>
			</div>
		</div>
	</footer>
</div>
