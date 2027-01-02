import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import EntityHero from './EntityHero.svelte';

describe('EntityHero and public tag discovery links', () => {
	it('renders personal tags as clickable normalized /tag/ links and community tags as non-interactive genre labels', () => {
		const { body } = render(EntityHero, {
			props: {
				entityType: 'artist',
				title: 'Cocteau Twins',
				artistName: 'Cocteau Twins',
				seed: 'Cocteau Twins',
				totalPlays: 4812,
				totalListeners: 184,
				tags: [
					{ tag: 'Shoegaze', count: 12, source: 'personal' },
					{ tag: 'Dream_Pop', count: 8, source: 'personal' },
					{ tag: 'ethereal wave', count: 5, source: 'community' },
					{ tag: 'post-punk', count: 3, source: 'community' }
				]
			}
		});

		expect(body).toContain('aria-label="Listener tags"');
		expect(body).toContain('href="/tag/shoegaze"');
		expect(body).toContain('href="/tag/dream-pop"');
		expect(body).toContain('aria-label="MusicBrainz genres"');
		expect(body).toContain('Genres:');
		expect(body).toContain('ethereal wave');
		expect(body).toContain('post-punk');
		expect(body).not.toContain('href="/tag/ethereal-wave"');
		expect(body).not.toContain('href="/tag/post-punk"');
	});

	it('normalizes TagEditor tag links with shared tagHref helper', () => {
		const here = dirname(fileURLToPath(import.meta.url));
		const tagEditorSrc = readFileSync(resolve(here, 'TagEditor.svelte'), 'utf8');
		expect(tagEditorSrc).toContain("import { tagHref } from '#lib/entity-urls';");
		expect(tagEditorSrc).toContain('href={tagHref(tag)}');
	});

	it('wires tags into SearchTypeahead, /search, global nav, and tag directory back-links', () => {
		const here = dirname(fileURLToPath(import.meta.url));
		const typeaheadSrc = readFileSync(resolve(here, 'SearchTypeahead.svelte'), 'utf8');
		const layoutSrc = readFileSync(resolve(here, '../../routes/+layout.svelte'), 'utf8');
		const tagPageSrc = readFileSync(resolve(here, '../../routes/tag/[tag]/+page.svelte'), 'utf8');
		const userTagsSrc = readFileSync(
			resolve(here, '../../routes/users/[identifier]/tags/+page.svelte'),
			'utf8'
		);
		const reportsSrc = readFileSync(
			resolve(here, '../../routes/users/[identifier]/reports/+page.svelte'),
			'utf8'
		);
		const searchSrc = readFileSync(resolve(here, '../../routes/search/+page.svelte'), 'utf8');

		expect(typeaheadSrc).toContain("heading: 'Tags'");
		expect(typeaheadSrc).toContain('results.tags');
		expect(typeaheadSrc).toContain('Search music, tags, or listeners');
		expect(layoutSrc.match(/resolve\('\/tags'\)/g)).toHaveLength(3);
		expect(tagPageSrc).toContain('href="/tags"');
		expect(tagPageSrc).toContain('All tags');
		expect(userTagsSrc).toContain('href="/tags"');
		expect(userTagsSrc).toContain('Browse node tags');
		expect(reportsSrc).toContain('href={tagHref(t.tag)}');
		expect(searchSrc).toContain("{ id: 'tags', label: 'Tags' }");
		expect(searchSrc).toContain('data.results.tags.length');
	});
});
