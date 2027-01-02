import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import EntityPersonalSummary from './EntityPersonalSummary.svelte';

describe('EntityPersonalSummary', () => {
	it('renders first played, last played, and library drill-down link when viewer has plays', () => {
		const html = render(EntityPersonalSummary, {
			props: {
				totalPlays: 142,
				firstPlayed: '2023-03-15T10:00:00.000Z',
				lastPlayed: '2026-01-15T12:00:00.000Z',
				libraryHref: '/users/alice?artist=Boards%20of%20Canada'
			}
		}).body;

		expect(html).toContain('Your listening summary');
		expect(html).toContain('First played');
		expect(html).toContain('Mar 2023');
		expect(html).toContain('Last played');
		expect(html).toContain('href="/users/alice?artist=Boards%20of%20Canada"');
		expect(html).toContain('View all 142');
		expect(html).toContain('plays in your library');
	});

	it('renders empty state when viewer has 0 plays', () => {
		const html = render(EntityPersonalSummary, {
			props: {
				totalPlays: 0,
				firstPlayed: null,
				lastPlayed: null,
				libraryHref: '/users/alice?artist=Boards%20of%20Canada'
			}
		}).body;

		expect(html).toContain('Your listening summary');
		expect(html).toContain("You haven't scrobbled this yet.");
		expect(html).not.toContain('View all');
	});
});
