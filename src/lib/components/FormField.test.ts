import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import FormField from './FormField.svelte';

interface SnippetProps {
	describedby: string | undefined;
	invalid: 'true' | undefined;
}

function createInputSnippet(id: string) {
	return createRawSnippet<[SnippetProps]>((getProps) => ({
		render: () => {
			const { describedby, invalid } = getProps();
			const attrs = [
				`id="${id}"`,
				describedby ? `aria-describedby="${describedby}"` : '',
				invalid ? `aria-invalid="${invalid}"` : ''
			]
				.filter(Boolean)
				.join(' ');
			return `<input ${attrs} />`;
		}
	}));
}

describe('FormField', () => {
	it('omits aria-describedby and aria-invalid when no hint, error, or invalid state is active', () => {
		const result = render(FormField, {
			props: {
				id: 'artist',
				label: 'Artist',
				children: createInputSnippet('artist')
			}
		});

		expect(result.body).toContain('<label for="artist" class="fs-label">Artist</label>');
		expect(result.body).toContain('<input id="artist" />');
		expect(result.body).not.toContain('aria-describedby');
		expect(result.body).not.toContain('aria-invalid');
		expect(result.body).not.toContain('role="alert"');
	});

	it('links hint text via describedby without setting aria-invalid', () => {
		const result = render(FormField, {
			props: {
				id: 'manual-album',
				label: 'Album (optional)',
				hint: 'Adding an album lets FediScrobble look up cover artwork.',
				children: createInputSnippet('manual-album')
			}
		});

		expect(result.body).toContain('aria-describedby="manual-album-hint"');
		expect(result.body).not.toContain('aria-invalid');
		expect(result.body).toContain(
			'<p id="manual-album-hint" class="fs-meta text-[var(--fs-muted)]">Adding an album lets FediScrobble look up cover artwork.</p>'
		);
	});

	it('renders inline error alert with id="{id}-error" and sets invalid="true"', () => {
		const result = render(FormField, {
			props: {
				id: 'handle',
				label: 'Handle',
				error: 'Enter a valid handle.',
				children: createInputSnippet('handle')
			}
		});

		expect(result.body).toContain('aria-describedby="handle-error"');
		expect(result.body).toContain('aria-invalid="true"');
		expect(result.body).toContain(
			'<p id="handle-error" role="alert" class="fs-meta text-[var(--fs-danger)]">Enter a valid handle.</p>'
		);
	});

	it('combines hint, inline error, and external describedBy IDs without duplicates', () => {
		const result = render(FormField, {
			props: {
				id: 'manual-listened-at',
				label: 'Date and time',
				hint: 'Pick a past date and time.',
				error: 'Timestamp is too far in the future.',
				describedBy: 'manual-scrobble-error   manual-listened-at-hint extra-note',
				children: createInputSnippet('manual-listened-at')
			}
		});

		expect(result.body).toContain(
			'aria-describedby="manual-listened-at-hint manual-listened-at-error manual-scrobble-error extra-note"'
		);
		expect(result.body).toContain('aria-invalid="true"');
		expect(result.body).toContain('id="manual-listened-at-hint"');
		expect(result.body).toContain('id="manual-listened-at-error" role="alert"');
	});

	it('supports external invalid and describedBy without rendering an inline error element', () => {
		const result = render(FormField, {
			props: {
				id: 'compare-a',
				label: 'First listener',
				describedBy: 'compare-error',
				invalid: true,
				children: createInputSnippet('compare-a')
			}
		});

		expect(result.body).toContain('aria-describedby="compare-error"');
		expect(result.body).toContain('aria-invalid="true"');
		expect(result.body).not.toContain('role="alert"');
	});

	it('ignores whitespace-only hint, error, and describedBy values', () => {
		const result = render(FormField, {
			props: {
				id: 'pg-handle',
				label: 'Listener username',
				hint: '   ',
				error: '  ',
				describedBy: '   ',
				children: createInputSnippet('pg-handle')
			}
		});

		expect(result.body).not.toContain('aria-describedby');
		expect(result.body).not.toContain('aria-invalid');
		expect(result.body).not.toContain('pg-handle-hint');
		expect(result.body).not.toContain('pg-handle-error');
	});

	it('remains compatible with callers that pass a zero-argument children snippet', () => {
		const legacyChild = createRawSnippet(() => ({
			render: () => '<input id="fediverse-handle" type="text" />'
		}));

		const result = render(FormField, {
			props: {
				id: 'fediverse-handle',
				label: 'Your Fediverse handle',
				children: legacyChild
			}
		});

		expect(result.body).toContain(
			'<label for="fediverse-handle" class="fs-label">Your Fediverse handle</label>'
		);
		expect(result.body).toContain('<input id="fediverse-handle" type="text" />');
	});
});
