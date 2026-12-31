import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ObsessionCard from './ObsessionCard.svelte';
import ObsessionModal from './ObsessionModal.svelte';
import type { ObsessionView } from '#lib/obsession';

const SAMPLE_OBSESSION: ObsessionView = {
	id: 'obs-1',
	track: 'Jigsaw Falling Into Place',
	artist: 'Radiohead',
	album: 'In Rainbows',
	normalized_track_key: 'radiohead::jigsaw falling into place',
	recording_mbid: null,
	reason: 'Cannot stop replaying the second half build-up.',
	visibility: 'public',
	started_at: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
	expires_at: new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString(),
	ended_at: null,
	active: true,
	cover_url: null
};

describe('ObsessionCard', () => {
	it('renders track/artist/album links, countdown, reason quote, visibility cue, history link, and owner End button', () => {
		const html = render(ObsessionCard, {
			props: {
				obsession: SAMPLE_OBSESSION,
				isOwner: true,
				historyHref: '/users/jason/obsessions'
			}
		}).body;

		expect(html).toContain('Current obsession');
		expect(html).toContain('5 days left');
		expect(html).toContain('Jigsaw Falling Into Place');
		expect(html).toContain('/track/Radiohead/Jigsaw%20Falling%20Into%20Place');
		expect(html).toContain('/artist/Radiohead');
		expect(html).toContain('/album/Radiohead/In%20Rainbows');
		expect(html).toContain('Cannot stop replaying the second half build-up.');
		expect(html).toContain('Public');
		expect(html).toContain('End obsession');
		expect(html).toContain('View history');
		expect(html).toContain('/users/jason/obsessions');
	});

	it('renders the Edit button for owners when onedit is provided and hides it for visitors', () => {
		const ownerHtml = render(ObsessionCard, {
			props: {
				obsession: SAMPLE_OBSESSION,
				isOwner: true,
				historyHref: '/users/jason/obsessions',
				onedit: () => {}
			}
		}).body;

		expect(ownerHtml).toContain('aria-label="Edit current obsession"');
		expect(ownerHtml).toContain('>Edit</button>');
		expect(ownerHtml).toContain('End obsession');

		const visitorHtml = render(ObsessionCard, {
			props: {
				obsession: SAMPLE_OBSESSION,
				isOwner: false,
				historyHref: '/users/jason/obsessions',
				onedit: () => {}
			}
		}).body;

		expect(visitorHtml).not.toContain('Edit current obsession');
		expect(visitorHtml).not.toContain('End obsession');
	});

	it('hides the End obsession button for non-owner visitors', () => {
		const html = render(ObsessionCard, {
			props: {
				obsession: { ...SAMPLE_OBSESSION, visibility: 'followers' },
				isOwner: false,
				historyHref: '/users/jason/obsessions'
			}
		}).body;

		expect(html).toContain('Followers only');
		expect(html).toContain('View history');
		expect(html).not.toContain('End obsession');
	});
});

describe('ObsessionModal', () => {
	it('renders track summary, 200-char counter, visibility options, and replacement warning when another obsession is active', () => {
		const html = render(ObsessionModal, {
			props: {
				open: true,
				track: {
					artist: 'Portishead',
					track: 'Roads',
					album: 'Dummy'
				},
				currentObsession: SAMPLE_OBSESSION,
				onclose: () => {}
			}
		}).body;

		expect(html).toContain('Set as obsession');
		expect(html).toContain('Roads');
		expect(html).toContain('Portishead');
		expect(html).toContain('Dummy');
		expect(html).toContain('Replaces current obsession:');
		expect(html).toContain('Jigsaw Falling Into Place');
		expect(html).toContain('0/200');
		expect(html).toContain('maxlength="200"');
		expect(html).toContain('Public');
		expect(html).toContain('Unlisted');
		expect(html).toContain('Followers only');
		expect(html).toContain('End current obsession');
		expect(html).toContain('Save obsession');
	});

	it('shows edit mode without replacement warning when opening for the already-active track', () => {
		const html = render(ObsessionModal, {
			props: {
				open: true,
				track: {
					artist: 'Radiohead',
					track: 'Jigsaw Falling Into Place',
					album: 'In Rainbows'
				},
				currentObsession: SAMPLE_OBSESSION,
				onclose: () => {}
			}
		}).body;

		expect(html).toContain('Edit current obsession');
		expect(html).toContain('Already active:');
		expect(html).not.toContain('Replaces current obsession:');
		expect(html).toContain('Update obsession');
	});
});
