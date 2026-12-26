import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import CollagePreview from './CollagePreview.svelte';

describe('CollagePreview', () => {
	it('renders a fixed aspect-square container with width, height, alt, and initial loading overlay', () => {
		const result = render(CollagePreview, {
			props: {
				src: '/api/v1/actors/alice/collage.png?size=3&period=7d&labels=1',
				alt: '3x3 top albums collage for @alice@example.com'
			}
		});

		expect(result.body).toContain('aspect-square w-full');
		expect(result.body).toContain(
			'src="/api/v1/actors/alice/collage.png?size=3&amp;period=7d&amp;labels=1"'
		);
		expect(result.body).toContain('alt="3x3 top albums collage for @alice@example.com"');
		expect(result.body).toContain('width="900"');
		expect(result.body).toContain('height="900"');
		expect(result.body).toContain('role="status"');
		expect(result.body).toContain('Rendering collage…');
	});

	it('accepts custom dimensions and container class', () => {
		const result = render(CollagePreview, {
			props: {
				src: '/api/v1/actors/alice/collage.png?size=4&period=30d&labels=0',
				alt: '4x4 collage',
				width: 960,
				height: 960,
				class: 'shadow-md'
			}
		});

		expect(result.body).toContain('width="960"');
		expect(result.body).toContain('height="960"');
		expect(result.body).toContain('shadow-md');
	});
});
