<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';

	let status = $derived(page.status || 500);
	let message = $derived(
		page.error?.message ||
			(status === 404
				? 'We could not find that listener, crate, or route on this node.'
				: 'Something went sideways on the turntable. Please try again.')
	);
	let title = $derived(
		status === 404
			? 'Record not found'
			: status === 401 || status === 403
				? 'Access restricted'
				: status >= 400 && status < 500
					? 'Request could not be completed'
					: 'Something went wrong'
	);
</script>

<svelte:head>
	<title>{status} · {title} · FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-3xl px-4 py-12 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-10">
		<div class="flex flex-wrap items-center gap-6">
			<div class="shrink-0" aria-hidden="true">
				<svg viewBox="0 0 120 120" class="h-20 w-20 drop-shadow-lg">
					<circle cx="60" cy="60" r="57" fill="#090c11" stroke="#283448" stroke-width="2" />
					<circle cx="60" cy="60" r="45" fill="none" stroke="#182130" stroke-width="1.5" />
					<circle cx="60" cy="60" r="34" fill="none" stroke="#182130" stroke-width="1.5" />
					<circle cx="60" cy="60" r="19" fill="#ff8a5b" fill-opacity="0.85" />
					<circle cx="60" cy="60" r="5" fill="#090c11" />
				</svg>
			</div>

			<div class="min-w-0 flex-1">
				<p class="fs-meta fs-tabular font-semibold tracking-wider text-[var(--fs-warm)] uppercase">
					Error {status}
				</p>
				<h1 class="fs-display mt-1">{title}</h1>
				<p class="fs-body mt-3 max-w-[56ch] text-[var(--fs-muted)]">{message}</p>

				<div class="mt-6 flex flex-wrap items-center gap-3">
					<a href={resolve('/')} class="fs-btn-primary">Back to Club</a>
					<button type="button" onclick={() => history.back()} class="fs-btn-ghost">
						Go back
					</button>
				</div>
			</div>
		</div>
	</section>
</main>
