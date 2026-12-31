import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import EntityRecentPlays from './EntityRecentPlays.svelte';

const PLAY_LOCAL = {
	id: 'play-1',
	track: 'Teardrop',
	artist: 'Massive Attack',
	album: 'Mezzanine',
	cover_url: 'https://cdn.example/mezzanine.jpg',
	listened_at: '2026-01-15T12:00:00.000Z',
	actor: {
		handle: '@alice@scrobble.example',
		username: 'alice',
		display_name: 'Alice'
	}
};

const PLAY_REMOTE = {
	id: 'play-2',
	track: 'Angel',
	artist: 'Massive Attack',
	album: '',
	cover_url: null,
	listened_at: '2026-01-14T10:30:00.000Z',
	actor: {
		handle: '@bob@remote.social',
		username: null,
		display_name: 'Bob'
	}
};

describe('EntityRecentPlays', () => {
	it('renders empty state when plays is empty', () => {
		const html = render(EntityRecentPlays, {
			props: {
				plays: [],
				variant: 'artist'
			}
		}).body;

		expect(html).toContain('<h3 class="fs-h2 mb-4">Recent plays</h3>');
		expect(html).toContain('No recent plays in this period.');
		expect(html).not.toContain('<ul');
	});

	it('renders artist variant with AlbumArt, track primary, album + actor subtitle, and mobile timestamp padding', () => {
		const html = render(EntityRecentPlays, {
			props: {
				plays: [PLAY_LOCAL, PLAY_REMOTE],
				variant: 'artist'
			}
		}).body;

		expect(html).toContain('src="https://cdn.example/mezzanine.jpg"');
		expect(html).toContain('href="/track/Massive%20Attack/Teardrop"');
		expect(html).toContain('href="/album/Massive%20Attack/Mezzanine"');
		expect(html).toContain('href="/users/alice"');
		expect(html).toContain('Alice');
		expect(html).toContain('<span>Bob</span>');
		expect(html).toContain('href="/users/alice/listens/play-1"');
		expect(html).toContain('href="/listen/%40bob%40remote.social/play-2"');
		expect(html).toContain('datetime="2026-01-15T12:00:00.000Z"');
		expect(html).toContain('pl-[3.625rem] sm:pl-0');
	});

	it('renders album variant without AlbumArt, without album link, and without mobile timestamp padding', () => {
		const html = render(EntityRecentPlays, {
			props: {
				plays: [PLAY_LOCAL],
				variant: 'album'
			}
		}).body;

		expect(html).not.toContain('src="https://cdn.example/mezzanine.jpg"');
		expect(html).not.toContain('gap-3.5');
		expect(html).toContain('href="/track/Massive%20Attack/Teardrop"');
		expect(html).not.toContain('href="/album/Massive%20Attack/Mezzanine"');
		expect(html).toContain('href="/users/alice"');
		expect(html).toContain('href="/users/alice/listens/play-1"');
		expect(html).not.toContain('pl-[3.625rem] sm:pl-0');
	});

	it('renders track variant with AlbumArt, actor primary, "on <album>" subtitle, and mobile timestamp padding', () => {
		const html = render(EntityRecentPlays, {
			props: {
				plays: [PLAY_LOCAL, PLAY_REMOTE],
				variant: 'track'
			}
		}).body;

		expect(html).toContain('src="https://cdn.example/mezzanine.jpg"');
		expect(html).toContain('href="/users/alice"');
		expect(html).toContain('on');
		expect(html).toContain('href="/album/Massive%20Attack/Mezzanine"');
		expect(html).not.toContain('href="/track/Massive%20Attack/Teardrop"');
		expect(html).toContain('<span>Bob</span>');
		expect(html).toContain('pl-[3.625rem] sm:pl-0');
	});
});
