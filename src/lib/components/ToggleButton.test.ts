import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ToggleButton from './ToggleButton.svelte';

describe('ToggleButton', () => {
	it('renders a native button with boolean aria-pressed and omits aria-label without contextLabel', () => {
		const unpressed = render(ToggleButton, {
			props: {
				label: 'Pause live',
				pressed: false
			}
		});

		expect(unpressed.body).toContain('<button');
		expect(unpressed.body).toContain('type="button"');
		expect(unpressed.body).toContain('aria-pressed="false"');
		expect(unpressed.body).not.toContain('aria-label=');
		expect(unpressed.body).toContain('<span>Pause live</span>');

		const pressed = render(ToggleButton, {
			props: {
				label: 'Pause live',
				pressed: true
			}
		});

		expect(pressed.body).toContain('aria-pressed="true"');
		expect(pressed.body).not.toContain('aria-label=');
		expect(pressed.body).toContain('<span>Pause live</span>');
	});

	it('supports aria-pressed="mixed" and aria-describedby for pending toggle states', () => {
		const result = render(ToggleButton, {
			props: {
				label: 'Follow',
				contextLabel: 'Alice',
				pressed: 'mixed',
				'aria-describedby': 'follow-status-note'
			}
		});

		expect(result.body).toContain('aria-pressed="mixed"');
		expect(result.body).toContain('aria-label="Follow Alice"');
		expect(result.body).toContain('aria-describedby="follow-status-note"');
		expect(result.body).toContain('<span>Follow</span>');
	});

	it('builds aria-label starting with visible label when contextLabel is provided and ignores whitespace-only contextLabel', () => {
		const withContext = render(ToggleButton, {
			props: {
				label: 'Love',
				contextLabel: '  Teardrop by Massive Attack  ',
				pressed: true
			}
		});

		expect(withContext.body).toContain('aria-label="Love Teardrop by Massive Attack"');
		expect(withContext.body).toContain('<span>Love</span>');

		const blankContext = render(ToggleButton, {
			props: {
				label: 'Pause live',
				contextLabel: '   ',
				pressed: false
			}
		});

		expect(blankContext.body).not.toContain('aria-label=');
	});

	it('supports submit type, disabled, busy, custom class, and decorative leading icon snippet', () => {
		const heartIcon = createRawSnippet(() => ({
			render: () => '<span>♥</span>'
		}));

		const result = render(ToggleButton, {
			props: {
				type: 'submit',
				label: 'Love',
				contextLabel: 'Blue Monday by New Order',
				pressed: true,
				disabled: true,
				busy: true,
				class: 'fs-btn-ghost shrink-0',
				icon: heartIcon
			}
		});

		expect(result.body).toContain('type="submit"');
		expect(result.body).toContain('disabled');
		expect(result.body).toContain('aria-busy="true"');
		expect(result.body).toContain('aria-pressed="true"');
		expect(result.body).toContain('aria-label="Love Blue Monday by New Order"');
		expect(result.body).toContain('class="fs-btn-ghost shrink-0"');
		expect(result.body).toContain('aria-hidden="true"');
		expect(result.body).toContain('♥');
		expect(result.body).toContain('<span>Love</span>');
	});
});
