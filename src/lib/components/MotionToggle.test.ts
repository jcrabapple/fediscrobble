import { render } from 'svelte/server';
import { afterEach, describe, expect, it } from 'vitest';
import { resetMotionState, setMotionReduced } from '#lib/motion.svelte';
import MotionToggle from './MotionToggle.svelte';

describe('MotionToggle', () => {
	afterEach(() => {
		resetMotionState();
	});

	it('renders a native button with static Reduce motion label and aria-pressed="false" by default', () => {
		const result = render(MotionToggle);

		expect(result.body).toContain('<button');
		expect(result.body).toContain('type="button"');
		expect(result.body).toContain('aria-pressed="false"');
		expect(result.body).toContain('<span>Reduce motion</span>');
		expect(result.body).toContain('aria-hidden="true"');
	});

	it('reflects reduced motion state with aria-pressed="true" while keeping the label static', () => {
		setMotionReduced(true);
		const result = render(MotionToggle);

		expect(result.body).toContain('aria-pressed="true"');
		expect(result.body).toContain('<span>Reduce motion</span>');
	});
});
