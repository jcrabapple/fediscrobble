import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import EntityHero from './EntityHero.svelte';

describe('EntityHero', () => {
	it('renders Your plays as a filtered library link when viewerPlaysHref is provided and links community tags to /tag/[tag]', () => {
		const html = render(EntityHero, {
			props: {
				entityType: 'artist',
				title: 'Boards of Canada',
				artistName: 'Boards of Canada',
				seed: 'Boards of Canada',
				totalPlays: 18420,
				totalListeners: 312,
				viewerPlays: 142,
				viewerPlaysHref: '/users/alice?artist=Boards%20of%20Canada',
				tags: [
					{ tag: 'ambient', count: 12, source: 'community' },
					{ tag: 'art pop', count: 8, source: 'community' },
					{ tag: 'r&b', count: 4, source: 'personal' }
				]
			}
		}).body;

		expect(html).toContain('18,420');
		expect(html).toContain('312');
		expect(html).toContain('href="/users/alice?artist=Boards%20of%20Canada"');
		expect(html).toContain('142');
		expect(html).toContain('href="/tag/ambient"');
		expect(html).toContain('href="/tag/art-pop"');
		expect(html).toContain('href="/tag/r%26b"');
	});

	it('falls back to plain text for Your plays when viewerPlaysHref is null', () => {
		const html = render(EntityHero, {
			props: {
				entityType: 'track',
				title: 'Roygbiv',
				artistName: 'Boards of Canada',
				seed: 'Boards of Canada:Roygbiv',
				totalPlays: 50,
				totalListeners: 10,
				viewerPlays: 7,
				viewerPlaysHref: null
			}
		}).body;

		expect(html).toContain('Your plays');
		expect(html).toContain('>7');
		expect(html).not.toContain('/users/');
	});
});
