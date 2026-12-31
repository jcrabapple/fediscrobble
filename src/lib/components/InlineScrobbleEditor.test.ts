import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import InlineScrobbleEditor from './InlineScrobbleEditor.svelte';

const baseProps = {
	idPrefix: 'edit-1',
	track: 'Teardrop',
	artist: 'Massive Attack',
	album: 'Mezzanine',
	albumArtist: 'Massive Attack',
	recordingMbid: '11111111-1111-4111-8111-111111111111',
	releaseMbid: '22222222-2222-4222-8222-222222222222',
	isrc: '',
	oncancel: () => {}
};

describe('InlineScrobbleEditor', () => {
	it('renders 4 core metadata fields upfront, keeps Catalog IDs & MusicBrainz closed by default, and shows linked badge', () => {
		const { body } = render(InlineScrobbleEditor, {
			props: {
				...baseProps,
				mode: 'single'
			}
		});

		expect(body).toContain('for="edit-1-track"');
		expect(body).toContain('for="edit-1-artist"');
		expect(body).toContain('for="edit-1-album"');
		expect(body).toContain('for="edit-1-album-artist"');
		expect(body).toContain('Catalog IDs &amp; MusicBrainz');
		expect(body).toContain('2 linked');
		expect(body).toContain('<details');
		expect(body).not.toContain('<details open');
		expect(body).toContain('MusicBrainz linker');
	});

	it('omits the summary badge when no catalog identifiers are set', () => {
		const { body } = render(InlineScrobbleEditor, {
			props: {
				...baseProps,
				recordingMbid: '',
				releaseMbid: '',
				isrc: ''
			}
		});

		expect(body).toContain('Catalog IDs &amp; MusicBrainz');
		expect(body).not.toContain('linked');
	});

	it('renders plain-language helper text and Settings -> Rules link under both checkboxes in single mode', () => {
		const { body } = render(InlineScrobbleEditor, {
			props: {
				...baseProps,
				mode: 'single'
			}
		});

		expect(body).toContain('Apply to all matching listens');
		expect(body).toContain('Updates other plays with the same original artist and track.');
		expect(body).toContain('Remember edit rule');
		expect(body).toContain('Automatically applies this fix to future listens.');
		expect(body).toContain('/settings?tab=rules');
		expect(body).toContain('Settings → Rules');
	});

	it('disables Recording MBID, ISRC, and Remember edit rule with explanations in mixed-track bulk mode while keeping Release MBID enabled', () => {
		const { body } = render(InlineScrobbleEditor, {
			props: {
				...baseProps,
				mode: 'bulk',
				idPrefix: 'bulk-edit',
				track: '',
				artist: '',
				album: 'Mezzanine',
				albumArtist: '',
				recordingMbid: '',
				releaseMbid: '22222222-2222-4222-8222-222222222222',
				isrc: '',
				disableTrackSpecificCatalogIds: true,
				rememberRuleDisabled: true,
				rememberRuleDisabledReason:
					'Unavailable across mixed tracks — select spins of the same artist and track to save a reusable rule.'
			}
		});

		expect(body).toContain('1 linked');
		expect(body).toContain('Requires all selected spins to share the same artist and track.');
		expect(body).toMatch(/id="bulk-edit-recording-mbid"[^>]*disabled/);
		expect(body).toMatch(/id="bulk-edit-isrc"[^>]*disabled/);
		expect(body).not.toMatch(/id="bulk-edit-release-mbid"[^>]*disabled/);
		expect(body).toContain('Remember edit rule');
		expect(body).toMatch(/id="bulk-edit-remember-rule"[^>]*disabled/);
		expect(body).toContain(
			'Unavailable across mixed tracks — select spins of the same artist and track to save a reusable rule.'
		);
		expect(body).toContain('/settings?tab=rules');
		expect(body).not.toContain('Apply to all matching listens');
	});
});
