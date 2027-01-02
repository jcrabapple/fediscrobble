import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import EntityHead from './EntityHead.svelte';

describe('EntityHead', () => {
	it('renders title, description, and OpenGraph metadata in svelte:head for an artist', () => {
		const result = render(EntityHead, {
			props: {
				title: 'Massive Attack · FediScrobble',
				description: 'Massive Attack — 1,234 plays from 56 listeners on FediScrobble.',
				ogType: 'music.musician',
				ogDescription: '1,234 plays from 56 listeners.',
				canonicalUrl: 'https://scrobble.example/artist/Massive%20Attack',
				imageUrl: 'https://cdn.example/massive-attack.jpg'
			}
		});

		expect(result.head).toContain('<title>Massive Attack · FediScrobble</title>');
		expect(result.head).toContain(
			'<meta name="description" content="Massive Attack — 1,234 plays from 56 listeners on FediScrobble."'
		);
		expect(result.head).toContain('<meta property="og:type" content="music.musician"');
		expect(result.head).toContain(
			'<meta property="og:title" content="Massive Attack · FediScrobble"'
		);
		expect(result.head).toContain(
			'<meta property="og:description" content="1,234 plays from 56 listeners."'
		);
		expect(result.head).toContain(
			'<link rel="canonical" href="https://scrobble.example/artist/Massive%20Attack"'
		);
		expect(result.head).toContain(
			'<meta property="og:url" content="https://scrobble.example/artist/Massive%20Attack"'
		);
		expect(result.head).toContain(
			'<meta property="og:image" content="https://cdn.example/massive-attack.jpg"'
		);
	});

	it('renders album and track og:type values and fallback image URLs', () => {
		const albumHead = render(EntityHead, {
			props: {
				title: 'Mezzanine — Massive Attack · FediScrobble',
				description: 'Mezzanine by Massive Attack — 500 plays on FediScrobble.',
				ogType: 'music.album',
				ogDescription: '500 plays from 20 listeners.',
				canonicalUrl: 'https://scrobble.example/album/Massive%20Attack/Mezzanine',
				imageUrl: 'https://scrobble.example/og-card.png'
			}
		}).head;

		expect(albumHead).toContain('<meta property="og:type" content="music.album"');
		expect(albumHead).toContain(
			'<meta property="og:image" content="https://scrobble.example/og-card.png"'
		);

		const trackHead = render(EntityHead, {
			props: {
				title: 'Teardrop — Massive Attack · FediScrobble',
				description: 'Teardrop by Massive Attack — 300 plays on FediScrobble.',
				ogType: 'music.song',
				ogDescription: '300 plays from 15 listeners.',
				canonicalUrl: 'https://scrobble.example/track/Massive%20Attack/Teardrop',
				imageUrl: 'https://scrobble.example/og-card.png'
			}
		}).head;

		expect(trackHead).toContain('<meta property="og:type" content="music.song"');
		expect(trackHead).toContain('<title>Teardrop — Massive Attack · FediScrobble</title>');
	});
});
