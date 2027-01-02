import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import LibraryEntityPicker from './LibraryEntityPicker.svelte';

describe('LibraryEntityPicker', () => {
	it('renders ARIA combobox attributes and My library / Global catalog scope toggle', () => {
		const html = render(LibraryEntityPicker, {
			props: {
				id: 'feat-search',
				entityType: 'album',
				label: 'Search',
				defaultScope: 'me'
			}
		}).body;

		expect(html).toContain('role="combobox"');
		expect(html).toContain('aria-controls="feat-search-listbox"');
		expect(html).toContain('aria-autocomplete="list"');
		expect(html).toContain('aria-label="Catalog scope"');
		expect(html).toContain('My library');
		expect(html).toContain('Global catalog');
		expect(html).toContain('Search albums in your library');
	});

	it('renders selected catalog entity preview when an entity is selected in non-compact mode', () => {
		const html = render(LibraryEntityPicker, {
			props: {
				id: 'feat-search',
				entityType: 'album',
				selected: {
					type: 'album',
					title: 'Even In Arcadia',
					artist: 'Sleep Token',
					releaseId: 'rel-1',
					coverUrl: 'https://cdn.example.com/cover.jpg'
				}
			}
		}).body;

		expect(html).toContain('Even In Arcadia');
		expect(html).toContain('Sleep Token');
		expect(html).toContain('Catalog match');
		expect(html).toContain('Clear selected catalog item');
	});

	it('adapts placeholder text for tracks and artists', () => {
		const trackHtml = render(LibraryEntityPicker, {
			props: { id: 't-search', entityType: 'track' }
		}).body;
		expect(trackHtml).toContain('Search tracks in your library');

		const artistHtml = render(LibraryEntityPicker, {
			props: { id: 'a-search', entityType: 'artist' }
		}).body;
		expect(artistHtml).toContain('Search artists in your library');
	});
});
