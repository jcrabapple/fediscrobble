import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ProfileSectionTabs from './ProfileSectionTabs.svelte';

describe('ProfileSectionTabs', () => {
	it('renders all five tabs in fixed order and marks only the active tab with aria-current="page"', () => {
		const result = render(ProfileSectionTabs, {
			props: {
				basePath: '/@jcrabapple',
				activeSection: 'likes'
			}
		});

		expect(result.body).toContain('aria-label="Profile sections"');
		expect(result.body).toContain('fs-tablist');
		expect(result.body).toContain('fs-scroll-fade');

		const labels = ['Profile', 'Likes', 'Obsessions', 'Reports', 'Tags'];
		let lastIndex = -1;
		for (const label of labels) {
			const idx = result.body.indexOf(`>${label}</a>`);
			expect(idx, `expected tab ${label}`).toBeGreaterThan(lastIndex);
			lastIndex = idx;
		}

		expect(result.body).toContain('href="/@jcrabapple"');
		expect(result.body).toContain('href="/@jcrabapple/likes"');
		expect(result.body).toContain('href="/@jcrabapple/obsessions"');
		expect(result.body).toContain('href="/@jcrabapple/reports"');
		expect(result.body).toContain('href="/@jcrabapple/tags"');

		const activeMatches = result.body.match(/aria-current="page"/g) ?? [];
		expect(activeMatches).toHaveLength(1);
		expect(result.body).toMatch(/href="\/@jcrabapple\/likes"[^>]*aria-current="page"/);
	});
});
