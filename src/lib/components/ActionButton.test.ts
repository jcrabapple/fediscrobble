import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ActionButton from './ActionButton.svelte';

describe('ActionButton', () => {
	it('renders idle button with default children, aria-busy="false", and custom classes', () => {
		const label = createRawSnippet(() => ({
			render: () => '<span>Save schedule</span>'
		}));

		const result = render(ActionButton, {
			props: {
				class: 'fs-btn-ghost min-h-10',
				pending: false,
				pendingLabel: 'Saving…',
				children: label
			}
		});

		expect(result.body).toContain('<button');
		expect(result.body).toContain('type="button"');
		expect(result.body).toContain('aria-busy="false"');
		expect(result.body).not.toContain('disabled');
		expect(result.body).toContain('class="fs-btn-ghost min-h-10"');
		expect(result.body).toContain('<span>Save schedule</span>');
		expect(result.body).not.toContain('Saving…');
	});

	it('disables the button, sets aria-busy="true", and shows pendingLabel when pending', () => {
		const label = createRawSnippet(() => ({
			render: () => '<span>Continue as @alice</span>'
		}));

		const result = render(ActionButton, {
			props: {
				type: 'submit',
				class: 'fs-btn-primary w-full',
				pending: true,
				pendingLabel: 'Continuing…',
				children: label
			}
		});

		expect(result.body).toContain('type="submit"');
		expect(result.body).toContain('disabled');
		expect(result.body).toContain('aria-busy="true"');
		expect(result.body).toContain('Continuing…');
		expect(result.body).not.toContain('Continue as @alice');
	});

	it('supports disabled without pending and forwards aria-pressed and aria-label', () => {
		const label = createRawSnippet(() => ({
			render: () => '<span>Love</span>'
		}));

		const result = render(ActionButton, {
			props: {
				type: 'submit',
				class: 'fs-btn-ghost shrink-0',
				disabled: true,
				pending: false,
				'aria-pressed': true,
				'aria-label': 'Love Teardrop by Massive Attack',
				children: label
			}
		});

		expect(result.body).toContain('disabled');
		expect(result.body).toContain('aria-busy="false"');
		expect(result.body).toContain('aria-pressed="true"');
		expect(result.body).toContain('aria-label="Love Teardrop by Massive Attack"');
		expect(result.body).toContain('<span>Love</span>');
	});
});
