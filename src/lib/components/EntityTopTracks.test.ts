import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import EntityTopTracks from './EntityTopTracks.svelte';

describe('EntityTopTracks', () => {
	it('renders the heading and empty message when tracks is empty', () => {
		const html = render(EntityTopTracks, {
			props: {
				tracks: [],
				heading: 'Top tracks',
				emptyMessage: 'No tracks recorded in this period.'
			}
		}).body;

		expect(html).toContain('<h3 class="fs-h2 mb-4">Top tracks</h3>');
		expect(html).toContain('No tracks recorded in this period.');
		expect(html).not.toContain('<ol');
	});

	it('renders ranked tracks with links, singular/plural play counts, and clamped progress bars', () => {
		const html = render(EntityTopTracks, {
			props: {
				heading: 'Most played tracks',
				emptyMessage: 'No track plays recorded in this period.',
				tracks: [
					{
						track: 'Teardrop',
						artist: 'Massive Attack',
						normalized_track_key: 'massive attack::teardrop',
						plays: 100
					},
					{
						track: 'Angel',
						artist: 'Massive Attack',
						normalized_track_key: 'massive attack::angel',
						plays: 1
					}
				]
			}
		}).body;

		expect(html).toContain('<h3 class="fs-h2 mb-4">Most played tracks</h3>');
		expect(html).toContain('<ol class="fs-panel divide-y divide-[var(--fs-line)] p-4">');
		expect(html).toContain('1.');
		expect(html).toContain('href="/track/Massive%20Attack/Teardrop"');
		expect(html).toContain('Teardrop');
		expect(html).toContain('100\n\t\t\t\t\t\t\tplays');
		expect(html).toContain('style="width: 100%"');

		expect(html).toContain('2.');
		expect(html).toContain('href="/track/Massive%20Attack/Angel"');
		expect(html).toContain('Angel');
		expect(html).toContain('1\n\t\t\t\t\t\t\tplay');
		// 1 / 100 = 1%, clamped to minimum 8%
		expect(html).toContain('style="width: 8%"');
	});
});
