import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import EntityTopListeners from './EntityTopListeners.svelte';

describe('EntityTopListeners', () => {
	it('renders empty state when listeners is empty', () => {
		const html = render(EntityTopListeners, {
			props: {
				listeners: []
			}
		}).body;

		expect(html).toContain('<h3 class="fs-h2 mb-4">Top listeners</h3>');
		expect(html).toContain('No listeners in this period.');
		expect(html).not.toContain('<ol');
	});

	it('renders local listener with avatar and profile link, plus remote listener with initial fallback and plain name', () => {
		const html = render(EntityTopListeners, {
			props: {
				listeners: [
					{
						handle: '@alice@scrobble.example',
						username: 'alice',
						display_name: 'Alice',
						avatar_url: 'https://cdn.example/alice.png',
						plays: 1234
					},
					{
						handle: '@bob@remote.social',
						username: null,
						display_name: 'bob',
						avatar_url: null,
						plays: 42
					}
				]
			}
		}).body;

		expect(html).toContain('<ol class="fs-panel divide-y divide-[var(--fs-line)]">');
		expect(html).toContain('<img src="https://cdn.example/alice.png" alt=""');
		expect(html).toContain('href="/users/alice"');
		expect(html).toContain('Alice');
		expect(html).toContain('@alice@scrobble.example');
		expect(html).toContain('1,234');

		expect(html).toContain('aria-hidden="true"');
		expect(html).toContain('>B</span>');
		expect(html).toContain('<p class="fs-body truncate font-medium text-[var(--fs-ink)]">bob</p>');
		expect(html).toContain('@bob@remote.social');
		expect(html).toContain('42');
	});
});
