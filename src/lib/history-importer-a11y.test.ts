import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { announcePolite, announcer, resetAnnouncer } from './announcer.svelte.ts';
import HistoryImporter from './components/HistoryImporter.svelte';
import {
	announceImportStateTransition,
	formatImportReadinessAnnouncement,
	formatImportStateAnnouncement,
	IMPORT_SOURCE_TABS,
	resolveImportTabKeydown
} from './history-importer-a11y';

describe('resolveImportTabKeydown', () => {
	const tabCount = IMPORT_SOURCE_TABS.length;

	it('moves forward and wraps around on ArrowRight', () => {
		expect(resolveImportTabKeydown('ArrowRight', 0, tabCount, false)).toBe(1);
		expect(resolveImportTabKeydown('ArrowRight', 1, tabCount, false)).toBe(0);
	});

	it('moves backward and wraps around on ArrowLeft', () => {
		expect(resolveImportTabKeydown('ArrowLeft', 1, tabCount, false)).toBe(0);
		expect(resolveImportTabKeydown('ArrowLeft', 0, tabCount, false)).toBe(1);
	});

	it('jumps to first and last tabs on Home and End', () => {
		expect(resolveImportTabKeydown('Home', 1, tabCount, false)).toBe(0);
		expect(resolveImportTabKeydown('End', 0, tabCount, false)).toBe(tabCount - 1);
	});

	it('ignores unrelated keys', () => {
		expect(resolveImportTabKeydown('Tab', 0, tabCount, false)).toBeNull();
		expect(resolveImportTabKeydown('Enter', 0, tabCount, false)).toBeNull();
		expect(resolveImportTabKeydown('ArrowDown', 0, tabCount, false)).toBeNull();
	});

	it('returns null when tab switching is disabled while an import is running', () => {
		expect(resolveImportTabKeydown('ArrowRight', 0, tabCount, true)).toBeNull();
		expect(resolveImportTabKeydown('ArrowLeft', 1, tabCount, true)).toBeNull();
		expect(resolveImportTabKeydown('Home', 1, tabCount, true)).toBeNull();
		expect(resolveImportTabKeydown('End', 0, tabCount, true)).toBeNull();
	});

	it('returns null when tabCount is zero', () => {
		expect(resolveImportTabKeydown('ArrowRight', 0, 0, false)).toBeNull();
	});
});

describe('formatImportReadinessAnnouncement', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		resetAnnouncer();
	});

	afterEach(() => {
		resetAnnouncer();
		vi.useRealTimers();
	});

	it('formats singular play and batch counts without skipped rows', () => {
		expect(
			formatImportReadinessAnnouncement({ playCount: 1, batchCount: 1, skippedCount: 0 })
		).toBe('Ready: 1 valid play in 1 batch.');
	});

	it('formats plural play and batch counts with skipped rows', () => {
		expect(
			formatImportReadinessAnnouncement({ playCount: 1250, batchCount: 3, skippedCount: 4 })
		).toBe('Ready: 1,250 valid plays in 3 batches, 4 skipped.');
	});

	it('returns an empty string when no valid plays are parsed', () => {
		expect(
			formatImportReadinessAnnouncement({ playCount: 0, batchCount: 0, skippedCount: 5 })
		).toBe('');
	});

	it('publishes readiness text through announcePolite', () => {
		const message = formatImportReadinessAnnouncement({
			playCount: 500,
			batchCount: 1,
			skippedCount: 2
		});
		announcePolite(message);
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Ready: 500 valid plays in 1 batch, 2 skipped.');
	});
});

describe('HistoryImporter state transition announcements', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		resetAnnouncer();
	});

	afterEach(() => {
		resetAnnouncer();
		vi.useRealTimers();
	});

	it('announces parsing, running, cancelled, and completed transitions politely', () => {
		expect(announceImportStateTransition('parsing')).toBe('Parsing archive files.');
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Parsing archive files.');

		expect(announceImportStateTransition('running', { mode: 'files' })).toBe(
			'Importing archive listening history.'
		);
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Importing archive listening history.');

		expect(announceImportStateTransition('running', { mode: 'api' })).toBe(
			'Importing Last.fm listening history.'
		);
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Importing Last.fm listening history.');

		expect(
			announceImportStateTransition('cancelled', {
				detail: 'Import cancelled after 1 of 3 batches. 500 plays were saved.'
			})
		).toBe('Import cancelled after 1 of 3 batches. 500 plays were saved.');
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Import cancelled after 1 of 3 batches. 500 plays were saved.');

		expect(
			announceImportStateTransition('completed', {
				detail: 'Finished importing 1,200 plays (0 duplicates, 0 skipped).'
			})
		).toBe('Finished importing 1,200 plays (0 duplicates, 0 skipped).');
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Finished importing 1,200 plays (0 duplicates, 0 skipped).');
		expect(announcer.assertive).toBe('');
	});

	it('announces paused error transitions assertively and ignores idle state', () => {
		expect(formatImportStateAnnouncement('idle')).toBeNull();
		expect(announceImportStateTransition('idle')).toBe('');
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('');
		expect(announcer.assertive).toBe('');

		const pauseMsg = 'Batch 2 failed (500): Server error. Click Retry to resume from this batch.';
		expect(announceImportStateTransition('paused', { detail: pauseMsg })).toBe(pauseMsg);
		vi.advanceTimersByTime(25);
		expect(announcer.assertive).toBe(pauseMsg);
	});
});

describe('HistoryImporter ARIA markup', () => {
	it('renders wired tablist, roving tabindex, and tabpanel linkage without noisy live regions', () => {
		const { body } = render(HistoryImporter, {
			props: { defaultVisibility: 'public' }
		});

		expect(body).toContain('role="tablist"');
		expect(body).toContain('aria-label="Import source"');
		expect(body).toContain('id="import-source-tab-files"');
		expect(body).toContain('id="import-source-tab-api"');
		expect(body).toContain('aria-controls="import-source-panel"');
		expect(body).toContain('aria-selected="true"');
		expect(body).toContain('aria-selected="false"');
		expect(body).toContain('tabindex="0"');
		expect(body).toContain('tabindex="-1"');
		expect(body).toContain('id="import-source-panel"');
		expect(body).toContain('role="tabpanel"');
		expect(body).toContain('aria-labelledby="import-source-tab-files"');
		expect(body).not.toContain('aria-live="polite"');
	});
});
