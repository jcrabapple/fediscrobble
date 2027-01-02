import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			csrf: {
				// Route-aware CSRF origin verification is enforced in src/hooks.server.ts so external
				// non-cookie protocols (/2.0 Audioscrobbler, /api/webhooks/plex, /api/v1/*) work in prod.
				trustedOrigins: ['*']
			},
			adapter: adapter()
		})
	],
	test: {
		expect: { requireAssertions: true },
		fileParallelism: false,
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					globalSetup: ['./src/test/global-setup.ts'],
					env: {
						DATABASE_URL: './data/test.db',
						FEDISCROBBLE_DISABLE_ARTWORK_FETCH: '1',
						FEDISCROBBLE_DISABLE_FEDERATION: '1'
					},
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
