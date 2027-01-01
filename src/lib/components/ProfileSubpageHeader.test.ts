import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ProfileSubpageHeader from './ProfileSubpageHeader.svelte';

describe('ProfileSubpageHeader', () => {
	it('renders listener avatar, display name, handle, page heading, and shared five-tab bar without Back to links', () => {
		const result = render(ProfileSubpageHeader, {
			props: {
				profile: {
					username: 'jcrabapple',
					displayName: 'Jason Crabapple',
					handle: '@jcrabapple@dmv.community',
					avatarUrl: 'https://example.com/avatar.jpg'
				},
				basePath: '/@jcrabapple',
				activeSection: 'tags',
				heading: 'Tag cloud',
				subtitle: '12 tag applications'
			}
		});

		expect(result.body).toContain('src="https://example.com/avatar.jpg"');
		expect(result.body).toContain('Jason Crabapple');
		expect(result.body).toContain('@jcrabapple@dmv.community');
		expect(result.body).toContain('<h1');
		expect(result.body).toContain('Tag cloud');
		expect(result.body).toContain('12 tag applications');
		expect(result.body).toContain('aria-label="Profile sections"');
		expect(result.body).toMatch(/href="\/@jcrabapple\/tags"[^>]*aria-current="page"/);
		expect(result.body).not.toContain('Back to');
	});

	it('renders fallback initial when avatarUrl is absent', () => {
		const result = render(ProfileSubpageHeader, {
			props: {
				profile: {
					username: 'alice',
					displayName: null,
					handle: '@alice@example.com',
					avatarUrl: null
				},
				basePath: '/users/alice',
				activeSection: 'reports',
				heading: 'Listening report'
			}
		});

		expect(result.body).not.toContain('<img');
		expect(result.body).toContain('>A</div>');
		expect(result.body).toContain('alice');
		expect(result.body).toContain('@alice@example.com');
		expect(result.body).toMatch(/href="\/users\/alice\/reports"[^>]*aria-current="page"/);
	});
});
