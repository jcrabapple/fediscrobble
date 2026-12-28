import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { announcer, resetAnnouncer } from '#lib/announcer.svelte';
import { createStatusAnnouncementTracker } from '#lib/status-banner';
import StatusBanner from './StatusBanner.svelte';

describe('StatusBanner', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		resetAnnouncer();
	});

	afterEach(() => {
		resetAnnouncer();
		vi.useRealTimers();
	});

	it('renders inline success, warning, and error messages without live-region roles', () => {
		const success = render(StatusBanner, {
			props: { message: 'Settings saved.', tone: 'success', class: 'mt-3' }
		});
		expect(success.body).toContain('<p');
		expect(success.body).toContain('Settings saved.');
		expect(success.body).toContain('text-[var(--fs-accent)]');
		expect(success.body).toContain('mt-3');
		expect(success.body).not.toContain('role="status"');
		expect(success.body).not.toContain('role="alert"');
		expect(success.body).not.toContain('aria-live');

		const warning = render(StatusBanner, {
			props: { message: 'Rate limit reached — retrying.', tone: 'warning' }
		});
		expect(warning.body).toContain('text-[var(--fs-gold)]');
		expect(warning.body).not.toContain('role="status"');
		expect(warning.body).not.toContain('role="alert"');

		const error = render(StatusBanner, {
			props: { message: 'Network error.', tone: 'error', class: 'mt-2.5' }
		});
		expect(error.body).toContain('text-[var(--fs-danger)]');
		expect(error.body).toContain('mt-2.5');
		expect(error.body).not.toContain('role="status"');
		expect(error.body).not.toContain('role="alert"');
	});

	it('renders boxed status messages with surface and tone border classes', () => {
		const successBox = render(StatusBanner, {
			props: {
				message: 'Shared spin with your followers.',
				tone: 'success',
				variant: 'box',
				class: 'mb-5 !py-3'
			}
		});
		expect(successBox.body).toContain('<div');
		expect(successBox.body).toContain('bg-[var(--fs-surface)]');
		expect(successBox.body).toContain('border-[var(--fs-accent)]/40');
		expect(successBox.body).toContain('text-[var(--fs-accent)]');
		expect(successBox.body).toContain('mb-5 !py-3');
		expect(successBox.body).not.toContain('role="status"');
		expect(successBox.body).not.toContain('role="alert"');

		const errorBox = render(StatusBanner, {
			props: {
				message: 'Share failed (500)',
				tone: 'error',
				variant: 'box',
				class: 'mb-4'
			}
		});
		expect(errorBox.body).toContain('border-[var(--fs-danger)]/50');
		expect(errorBox.body).toContain('text-[var(--fs-danger)]');
		expect(errorBox.body).not.toContain('role="alert"');
	});

	it('forwards optional id attribute to inline and boxed elements', () => {
		const inline = render(StatusBanner, {
			props: { id: 'follow-handle-status', message: 'Handle not found.', tone: 'error' }
		});
		expect(inline.body).toContain('id="follow-handle-status"');

		const boxed = render(StatusBanner, {
			props: {
				id: 'boxed-status',
				message: 'Saved.',
				tone: 'success',
				variant: 'box'
			}
		});
		expect(boxed.body).toContain('id="boxed-status"');
	});

	it('renders nothing when message is null, undefined, or whitespace', () => {
		expect(render(StatusBanner, { props: { message: null } }).body).not.toContain('<p');
		expect(render(StatusBanner, { props: { message: undefined } }).body).not.toContain('<p');
		expect(render(StatusBanner, { props: { message: '   ' } }).body).not.toContain('<p');
	});

	it('does not trigger announcer updates during server-side rendering', () => {
		render(StatusBanner, { props: { message: 'Saved settings.', tone: 'success' } });
		render(StatusBanner, { props: { message: 'Save failed.', tone: 'error' } });

		vi.advanceTimersByTime(50);
		expect(announcer.polite).toBe('');
		expect(announcer.assertive).toBe('');
	});
});

describe('createStatusAnnouncementTracker', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		resetAnnouncer();
	});

	afterEach(() => {
		resetAnnouncer();
		vi.useRealTimers();
	});

	it('dispatches polite announcements for success and warning tones', () => {
		const tracker = createStatusAnnouncementTracker();

		expect(tracker.announce('Saved preferences.', 'success')).toBe(true);
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Saved preferences.');
		expect(announcer.assertive).toBe('');

		expect(tracker.announce('Rate limited — waiting 4s.', 'warning')).toBe(true);
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Rate limited — waiting 4s.');
		expect(announcer.assertive).toBe('');
	});

	it('dispatches assertive announcements for error tone', () => {
		const tracker = createStatusAnnouncementTracker();

		expect(tracker.announce('Failed to save settings.', 'error')).toBe(true);
		vi.advanceTimersByTime(25);
		expect(announcer.assertive).toBe('Failed to save settings.');
		expect(announcer.polite).toBe('');
	});

	it('suppresses duplicate announcements on unchanged re-renders and re-announces when announceKey changes or message clears', () => {
		const tracker = createStatusAnnouncementTracker();

		expect(tracker.announce('Saved.', 'success', 1)).toBe(true);
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Saved.');

		// Identical message, tone, and announceKey -> suppressed
		expect(tracker.announce('Saved.', 'success', 1)).toBe(false);
		expect(announcer.polite).toBe('Saved.');

		// Same message with incremented announceKey -> clears and re-announces
		expect(tracker.announce('Saved.', 'success', 2)).toBe(true);
		expect(announcer.polite).toBe('');
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Saved.');

		// Clearing to null resets tracker so identical message re-announces
		expect(tracker.announce(null, 'success', 2)).toBe(false);
		expect(tracker.announce('Saved.', 'success', 2)).toBe(true);
		expect(announcer.polite).toBe('');
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Saved.');
	});

	it('ignores empty or whitespace-only messages', () => {
		const tracker = createStatusAnnouncementTracker();

		expect(tracker.announce('', 'success')).toBe(false);
		expect(tracker.announce('   ', 'error')).toBe(false);
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('');
		expect(announcer.assertive).toBe('');
	});
});
