import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import { STATS_PERIODS } from '#lib/stats-period';
import EntityPeriodBar from './EntityPeriodBar.svelte';

describe('EntityPeriodBar', () => {
	it('renders the heading, Time period nav, all period links, and aria-current="page" only on the active period', () => {
		const html = render(EntityPeriodBar, {
			props: {
				heading: 'Catalog & listening ledger',
				canonicalPath: '/artist/Massive%20Attack',
				activePeriod: '30d'
			}
		}).body;

		expect(html).toContain('<h2 class="fs-h2 pb-2">Catalog &amp; listening ledger</h2>');
		expect(html).toContain('<nav aria-label="Time period"');

		for (const period of STATS_PERIODS) {
			expect(html).toContain(`href="/artist/Massive%20Attack?period=${period.value}"`);
			expect(html).toContain(`>${period.label}</a>`);
		}

		expect(html).toContain(
			'href="/artist/Massive%20Attack?period=30d" aria-current="page" class="fs-tab"'
		);
		expect(html.match(/aria-current="page"/g)).toHaveLength(1);
	});

	it('updates aria-current when a different activePeriod is passed', () => {
		const html = render(EntityPeriodBar, {
			props: {
				heading: 'Listening ledger',
				canonicalPath: '/track/Radiohead/Reckoner',
				activePeriod: 'all'
			}
		}).body;

		expect(html).toContain('<h2 class="fs-h2 pb-2">Listening ledger</h2>');
		expect(html).toContain(
			'href="/track/Radiohead/Reckoner?period=all" aria-current="page" class="fs-tab"'
		);
		expect(html.match(/aria-current="page"/g)).toHaveLength(1);
		expect(html).not.toContain('aria-label="Scope"');
	});

	it('renders the Global / My plays segmented toggle when signed in and preserves scope=mine across periods', () => {
		const html = render(EntityPeriodBar, {
			props: {
				heading: 'Catalog & listening ledger',
				canonicalPath: '/artist/Boards%20of%20Canada',
				activePeriod: '30d',
				activeScope: 'mine',
				showScopeToggle: true
			}
		}).body;

		expect(html).toContain('<nav aria-label="Scope" class="fs-scope-toggle">');
		expect(html).toContain(
			'href="/artist/Boards%20of%20Canada?period=30d&amp;scope=global" class="fs-scope-option"'
		);
		expect(html).toContain(
			'href="/artist/Boards%20of%20Canada?period=30d&amp;scope=mine" aria-current="page" class="fs-scope-option"'
		);

		for (const period of STATS_PERIODS) {
			expect(html).toContain(
				`href="/artist/Boards%20of%20Canada?period=${period.value}&amp;scope=mine"`
			);
		}
		expect(html.match(/aria-current="page"/g)).toHaveLength(2);
	});

	it('marks Global active when showScopeToggle is true and activeScope is global', () => {
		const html = render(EntityPeriodBar, {
			props: {
				heading: 'Catalog & listening ledger',
				canonicalPath: '/artist/Boards%20of%20Canada',
				activePeriod: 'all',
				activeScope: 'global',
				showScopeToggle: true
			}
		}).body;

		expect(html).toContain(
			'href="/artist/Boards%20of%20Canada?period=all&amp;scope=global" aria-current="page" class="fs-scope-option"'
		);
		expect(html).toContain(
			'href="/artist/Boards%20of%20Canada?period=all&amp;scope=mine" class="fs-scope-option"'
		);
		expect(html).toContain(
			'href="/artist/Boards%20of%20Canada?period=all" aria-current="page" class="fs-tab"'
		);
	});
});
