import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	announceAssertive,
	announcePolite,
	announcer,
	resetAnnouncer
} from './announcer.svelte.ts';

describe('announcer', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		resetAnnouncer();
	});

	afterEach(() => {
		resetAnnouncer();
		vi.useRealTimers();
	});

	it('announces polite messages after clearing for a tick', () => {
		announcePolite('Copied server URL');
		expect(announcer.polite).toBe('');

		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Copied server URL');
	});

	it('re-announces repeated identical polite messages by clearing first', () => {
		announcePolite('Copied server URL');
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Copied server URL');

		announcePolite('Copied server URL');
		expect(announcer.polite).toBe('');

		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Copied server URL');
	});

	it('announces assertive messages independently from polite messages', () => {
		announcePolite('Live stream paused');
		announceAssertive('Failed to copy to clipboard');

		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Live stream paused');
		expect(announcer.assertive).toBe('Failed to copy to clipboard');
	});

	it('coalesces rapid consecutive announcements to the latest message', () => {
		announcePolite('First message');
		vi.advanceTimersByTime(10);
		announcePolite('Second message');
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('Second message');
	});

	it('ignores empty or whitespace-only messages', () => {
		announcePolite('   ');
		announceAssertive('');
		vi.advanceTimersByTime(25);
		expect(announcer.polite).toBe('');
		expect(announcer.assertive).toBe('');
	});
});
