import { describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import ComparePage from './+page.svelte';
import type { PageData } from './$types';

vi.mock('$app/paths', () => ({
	resolve: (route: string, params?: Record<string, string>) => {
		if (!params) return route;
		return route.replace(/\[([^\]]+)\]/g, (_, key: string) =>
			encodeURIComponent(params[key] ?? '')
		);
	}
}));

function makePageData(overrides: Partial<PageData> = {}): PageData {
	return {
		publicOrigin: 'https://fediscrobble.app',
		handleA: 'jamie',
		handleB: 'maya',
		period: '30d',
		comparison: null,
		errorMessage: null,
		viewer: {
			actorId: 'actor-jamie',
			username: 'jamie',
			handle: '@jamie@fediscrobble.app',
			displayName: 'Jamie'
		},
		neighbors: {
			period: '30d',
			neighbors: [
				{
					handle: '@maya@fediscrobble.app',
					username: 'maya',
					display_name: 'Maya Chen',
					avatar_url: null,
					score: 84,
					label: 'Twin listeners',
					shared_artists: ['Alvvays', 'Beach House']
				},
				{
					handle: '@devon@fediscrobble.app',
					username: 'devon',
					display_name: 'Devon Brooks',
					avatar_url: null,
					score: 71,
					label: 'Strong match',
					shared_artists: ['Slowdive']
				},
				{
					handle: '@remote@music.example',
					username: null,
					display_name: 'Remote Listener',
					avatar_url: null,
					score: 52,
					label: 'Kindred',
					shared_artists: ['Cocteau Twins']
				}
			],
			recommendations: [
				{
					artist: 'Slowdive',
					sample_album: 'Souvlaki',
					cover_url: null,
					neighbor_count: 2,
					neighbor_handles: ['@maya@fediscrobble.app', '@remote@music.example'],
					neighbor_refs: [
						{
							handle: '@maya@fediscrobble.app',
							username: 'maya',
							display_name: 'Maya Chen'
						},
						{
							handle: '@remote@music.example',
							username: null,
							display_name: 'Remote Listener'
						}
					]
				}
			]
		},
		...overrides
	};
}

describe('/compare taste neighbors panel', () => {
	it('renders privacy link, neighbor profile links, shared artist links, active indicator, compare actions, and linked recommendations', () => {
		const html = render(ComparePage, { props: { data: makePageData() } }).body;
		const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, '');

		// Requirement 1: Settings -> Privacy links to /settings?tab=privacy
		expect(cleanHtml).toContain('href="/settings?tab=privacy"');
		expect(cleanHtml).toContain('Settings -> Privacy</a>');

		// Requirement 2: Local neighbors link to /users/<username>; null username stays plain text
		expect(cleanHtml).toContain('href="/users/maya"');
		expect(cleanHtml).toContain('Maya Chen');
		expect(cleanHtml).toContain('href="/users/devon"');
		expect(cleanHtml).toContain('Devon Brooks');
		expect(cleanHtml).toContain(
			'<span class="font-semibold text-[var(--fs-ink)]">Remote Listener</span>'
		);
		expect(cleanHtml).not.toContain('href="/users/remote"');

		// Requirement 3: Shared artists link via artistHref with clean comma-space separation
		expect(cleanHtml).toContain('href="/artist/Alvvays"');
		expect(cleanHtml).toContain('href="/artist/Beach%20House"');
		expect(cleanHtml).toContain('href="/artist/Slowdive"');
		expect(cleanHtml).toContain(
			'Alvvays</a>, <a href="/artist/Beach%20House" class="fs-link-muted">Beach House</a>'
		);
		expect(cleanHtml).not.toContain('Alvvays</a> ,');

		// Requirement 4 & 5: Active neighbor shows Comparing indicator and active row highlight; others show Compare links
		expect(cleanHtml).toContain('data-active="true"');
		expect(cleanHtml).toContain('aria-current="true"');
		expect(cleanHtml).toContain('Comparing');
		expect(cleanHtml).not.toContain('aria-label="Compare taste with Maya Chen"');

		expect(cleanHtml).toContain('href="/compare?a=jamie&amp;b=devon&amp;period=30d"');
		expect(cleanHtml).toContain('aria-label="Compare taste with Devon Brooks"');

		expect(cleanHtml).toContain(
			'href="/compare?a=jamie&amp;b=%40remote%40music.example&amp;period=30d"'
		);
		expect(cleanHtml).toContain('aria-label="Compare taste with Remote Listener"');

		// Requirement 7: Recommended sample album links via albumHref; local neighbor_refs link to /users/<username>
		expect(cleanHtml).toContain('href="/album/Slowdive/Souvlaki"');
		expect(cleanHtml).toContain('>@maya@fediscrobble.app</a>, @remote@music.example');
	});

	it('preserves period=all in Compare action URLs', () => {
		const html = render(ComparePage, {
			props: { data: makePageData({ handleB: '', period: 'all' }) }
		}).body;

		expect(html).toContain('href="/compare?a=jamie&amp;b=maya&amp;period=all"');
		expect(html).toContain('aria-label="Compare taste with Maya Chen"');
		expect(html).not.toContain('data-active="true"');
	});

	it('does not highlight a neighbor as Comparing when neither side is the viewer', () => {
		const html = render(ComparePage, {
			props: { data: makePageData({ handleA: 'bob', handleB: 'maya' }) }
		}).body;

		expect(html).not.toContain('data-active="true"');
		expect(html).not.toContain('aria-current="true"');
		expect(html).toContain('aria-label="Compare taste with Maya Chen"');
		expect(html).toContain('href="/compare?a=jamie&amp;b=maya&amp;period=30d"');
	});

	it('highlights a neighbor when viewer is handleB and neighbor is handleA', () => {
		const html = render(ComparePage, {
			props: { data: makePageData({ handleA: 'maya', handleB: '@jamie@fediscrobble.app' }) }
		}).body;

		expect(html).toContain('data-active="true"');
		expect(html).toContain('aria-current="true"');
		expect(html).not.toContain('aria-label="Compare taste with Maya Chen"');
	});
});
