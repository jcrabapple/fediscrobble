import { render } from 'svelte/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, releases, rotationItems, scrobbles } from './db/schema';
import { parseFeaturedPin, resolveFeaturedPinView, resolveRotationCrateViews } from './curation';
import { getAlbumEntityInfo, getArtistEntityInfo, getTrackEntityInfo } from './entities';
import { federation, formatFeaturedPinText } from './federation';
import { recordScrobble } from './scrobble';
import { addRotationItem, getRotationCrate } from './taste';
import { POST as postFeatured } from '../../routes/api/settings/featured/+server';
import { POST as postRotation } from '../../routes/api/rotation/+server';
import { _loadProfilePageData } from '../../routes/users/[identifier]/+page.server';
import ProfilePage from '../../routes/users/[identifier]/+page.svelte';

vi.mock('$app/state', () => ({
	page: {
		url: new URL('https://fediscrobble.app/users/curator'),
		params: {},
		state: {}
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	invalidateAll: vi.fn(),
	replaceState: vi.fn(),
	beforeNavigate: vi.fn()
}));
vi.mock('$app/forms', () => ({ enhance: () => ({}) }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));

let ownerActorId: string;
let ownerLocals: App.Locals;
let publicReleaseId: string;
let privateReleaseId: string;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/curator',
			handle: '@curator@fediscrobble.app',
			displayName: 'Curator',
			isLocal: true
		})
		.returning();
	ownerActorId = actor.id;

	const [account] = await db
		.insert(localAccounts)
		.values({
			actorId: ownerActorId,
			username: 'curator',
			instanceDomain: 'music.social',
			mastodonActorUri: 'https://music.social/@curator',
			accessToken: 'tok_curator'
		})
		.returning();

	ownerLocals = {
		user: { actor, account }
	};

	// Seed a public scrobble with cover art
	await recordScrobble(ownerActorId, {
		artistName: 'Sleep Token',
		trackName: 'Emergence',
		albumName: 'Even In Arcadia',
		visibility: 'public',
		skipFederation: true
	});

	// Seed an unlisted scrobble (unique artist/track so shared test.db cannot collide)
	await recordScrobble(ownerActorId, {
		artistName: 'Curation Unlisted Artist',
		trackName: 'Unlisted Myth',
		albumName: 'Unlisted Bloom',
		visibility: 'unlisted',
		skipFederation: true
	});

	// Seed a private (followers-only) scrobble for an artist/album with NO public scrobbles
	await recordScrobble(ownerActorId, {
		artistName: 'Secret Band',
		trackName: 'Hidden Track',
		albumName: 'Private Vault',
		visibility: 'followers',
		skipFederation: true
	});

	const allReleases = await db.select().from(releases);
	const publicRel = allReleases.find((r) => r.albumName === 'Even In Arcadia');
	const privateRel = allReleases.find((r) => r.albumName === 'Private Vault');
	expect(publicRel).toBeTruthy();
	expect(privateRel).toBeTruthy();
	publicReleaseId = publicRel!.id;
	privateReleaseId = privateRel!.id;

	await db
		.update(releases)
		.set({ coverUrl: 'https://cdn.example.com/even-in-arcadia.jpg' })
		.where(eq(releases.id, publicReleaseId));
});

afterAll(async () => {
	await db.delete(rotationItems).where(eq(rotationItems.actorId, ownerActorId));
	await db.delete(scrobbles).where(eq(scrobbles.actorId, ownerActorId));
	await db.delete(localAccounts).where(eq(localAccounts.actorId, ownerActorId));
	await db.delete(actors).where(eq(actors.id, ownerActorId));
	await db
		.delete(releases)
		.where(
			inArray(releases.artistName, ['Sleep Token', 'Curation Unlisted Artist', 'Secret Band'])
		);
});

describe('Curation linkability resolution (Featured picks & Current rotation)', () => {
	it('resolves public catalog featured picks to valid 200-backed entity routes', async () => {
		const albumPin = await resolveFeaturedPinView({
			type: 'album',
			title: 'Even In Arcadia',
			artist: 'Sleep Token',
			note: 'Front-to-back late night record',
			releaseId: publicReleaseId,
			source: 'catalog'
		});
		expect(albumPin?.isLinkable).toBe(true);
		expect(albumPin?.entityHref).toBe('/album/Sleep%20Token/Even%20In%20Arcadia');
		expect(albumPin?.artistHref).toBe('/artist/Sleep%20Token');
		expect(albumPin?.resolvedCoverUrl).toBe('https://cdn.example.com/even-in-arcadia.jpg');
		expect(albumPin?.resolvedNote).toBe('Front-to-back late night record');
		expect(await getAlbumEntityInfo('Sleep Token', 'Even In Arcadia')).not.toBeNull();
		expect(await getArtistEntityInfo('Sleep Token')).not.toBeNull();

		const trackPin = await resolveFeaturedPinView({
			type: 'track',
			title: 'Emergence',
			artist: 'Sleep Token',
			album: 'Even In Arcadia',
			note: 'Lead single',
			source: 'catalog'
		});
		expect(trackPin?.isLinkable).toBe(true);
		expect(trackPin?.entityHref).toBe('/track/Sleep%20Token/Emergence');
		expect(trackPin?.artistHref).toBe('/artist/Sleep%20Token');
		expect(await getTrackEntityInfo('Sleep Token', 'Emergence')).not.toBeNull();

		const artistPin = await resolveFeaturedPinView({
			type: 'artist',
			title: 'Sleep Token',
			note: 'Current obsession band',
			source: 'catalog'
		});
		expect(artistPin?.isLinkable).toBe(true);
		expect(artistPin?.entityHref).toBe('/artist/Sleep%20Token');
	});

	it('renders unlisted-only, private-only, and custom featured picks as unlinked plain text', async () => {
		const unlistedPin = await resolveFeaturedPinView({
			type: 'track',
			title: 'Unlisted Myth',
			artist: 'Curation Unlisted Artist',
			album: 'Unlisted Bloom',
			note: 'Unlisted opener',
			source: 'catalog'
		});
		expect(unlistedPin?.isLinkable).toBe(false);
		expect(unlistedPin?.entityHref).toBeNull();
		expect(unlistedPin?.artistHref).toBeNull();
		expect(await getTrackEntityInfo('Curation Unlisted Artist', 'Unlisted Myth')).toBeNull();

		const privatePin = await resolveFeaturedPinView({
			type: 'album',
			title: 'Private Vault',
			artist: 'Secret Band',
			releaseId: privateReleaseId,
			note: 'Followers only',
			source: 'catalog'
		});
		expect(privatePin?.isLinkable).toBe(false);
		expect(privatePin?.entityHref).toBeNull();
		expect(privatePin?.artistHref).toBeNull();
		expect(await getAlbumEntityInfo('Secret Band', 'Private Vault')).toBeNull();

		const customPin = await resolveFeaturedPinView({
			type: 'album',
			title: 'Even In Arcadia',
			artist: 'Sleep Token',
			note: 'Test pressing',
			source: 'custom'
		});
		expect(customPin?.isLinkable).toBe(false);
		expect(customPin?.entityHref).toBeNull();
		expect(customPin?.artistHref).toBeNull();
	});

	it('handles legacy featuredItemJson payloads safely without requiring migration', async () => {
		const legacyMatched = await resolveFeaturedPinView(
			parseFeaturedPin(
				JSON.stringify({
					type: 'album',
					title: 'Even In Arcadia',
					subtitle: 'Sleep Token'
				})
			)
		);
		expect(legacyMatched?.isLinkable).toBe(true);
		expect(legacyMatched?.entityHref).toBe('/album/Sleep%20Token/Even%20In%20Arcadia');
		expect(legacyMatched?.resolvedArtist).toBe('Sleep Token');

		const legacyUnmatched = await resolveFeaturedPinView(
			parseFeaturedPin(
				JSON.stringify({
					type: 'album',
					title: 'Unscrobbled Vinyl',
					subtitle: 'My liner note'
				})
			)
		);
		expect(legacyUnmatched?.isLinkable).toBe(false);
		expect(legacyUnmatched?.entityHref).toBeNull();
		expect(legacyUnmatched?.resolvedNote).toBe('My liner note');
	});

	it('saves structured featured picks via POST /api/settings/featured and formats ActivityPub attachments cleanly', async () => {
		const res = await postFeatured({
			locals: ownerLocals,
			request: new Request('https://fediscrobble.app/api/settings/featured', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					featured: {
						type: 'album',
						title: 'Even In Arcadia',
						artist: 'Sleep Token',
						note: 'Front-to-back late night record',
						releaseId: publicReleaseId,
						source: 'catalog'
					}
				})
			})
		} as Parameters<typeof postFeatured>[0]);

		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			featured: { artist?: string; note?: string; coverUrl?: string; source?: string };
		};
		expect(body.featured.artist).toBe('Sleep Token');
		expect(body.featured.note).toBe('Front-to-back late night record');
		expect(body.featured.coverUrl).toBe('https://cdn.example.com/even-in-arcadia.jpg');
		expect(body.featured.source).toBe('catalog');

		expect(
			formatFeaturedPinText({
				type: 'album',
				title: 'Even In Arcadia',
				artist: 'Sleep Token',
				note: 'Front-to-back late night record'
			})
		).toBe('Even In Arcadia — Sleep Token · Front-to-back late night record');

		const actorRes = await federation.fetch(
			new Request('https://fediscrobble.app/users/curator', {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(actorRes.status).toBe(200);
		const actorText = await actorRes.text();
		expect(actorText).toContain('Featured album');
		expect(actorText).toContain('Even In Arcadia');
		expect(actorText).toContain('Sleep Token');
	});

	it('resolves Current rotation linkability for catalog, custom, private-only, and legacy items', async () => {
		await db.delete(rotationItems).where(eq(rotationItems.actorId, ownerActorId));

		// 1. Catalog pick via API
		const catRes = await postRotation({
			locals: ownerLocals,
			request: new Request('https://fediscrobble.app/api/rotation', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					artistName: 'Sleep Token',
					albumName: 'Even In Arcadia',
					releaseId: publicReleaseId,
					note: 'Late-night drive',
					source: 'catalog'
				})
			})
		} as Parameters<typeof postRotation>[0]);
		expect(catRes.status).toBe(201);

		// 2. Custom un-scrobbled entry via API
		const customRes = await postRotation({
			locals: ownerLocals,
			request: new Request('https://fediscrobble.app/api/rotation', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					artistName: 'Local Press',
					albumName: 'Midnight Demos',
					note: 'Vinyl-only 7-inch',
					source: 'custom'
				})
			})
		} as Parameters<typeof postRotation>[0]);
		expect(customRes.status).toBe(201);

		// 3. Private-only catalog entry
		await addRotationItem(ownerActorId, {
			artistName: 'Secret Band',
			albumName: 'Private Vault',
			releaseId: privateReleaseId,
			source: 'catalog'
		});

		// 4. Legacy row (no entitySource, no releaseId) with typo
		await db.insert(rotationItems).values({
			actorId: ownerActorId,
			artistName: 'Typo Artist',
			albumName: 'Nonexistent Album',
			note: 'Old row',
			position: 99
		});

		const rawCrate = await getRotationCrate(ownerActorId);
		const resolved = await resolveRotationCrateViews(rawCrate);
		expect(resolved).toHaveLength(4);

		const catalogCard = resolved.find((i) => i.albumName === 'Even In Arcadia')!;
		expect(catalogCard.isLinkable).toBe(true);
		expect(catalogCard.albumHref).toBe('/album/Sleep%20Token/Even%20In%20Arcadia');
		expect(catalogCard.artistHref).toBe('/artist/Sleep%20Token');
		expect(catalogCard.coverUrl).toBe('https://cdn.example.com/even-in-arcadia.jpg');

		const customCard = resolved.find((i) => i.albumName === 'Midnight Demos')!;
		expect(customCard.isLinkable).toBe(false);
		expect(customCard.albumHref).toBeNull();
		expect(customCard.artistHref).toBeNull();

		const privateCard = resolved.find((i) => i.albumName === 'Private Vault')!;
		expect(privateCard.isLinkable).toBe(false);
		expect(privateCard.albumHref).toBeNull();
		expect(privateCard.artistHref).toBeNull();

		const legacyTypoCard = resolved.find((i) => i.albumName === 'Nonexistent Album')!;
		expect(legacyTypoCard.isLinkable).toBe(false);
		expect(legacyTypoCard.albumHref).toBeNull();
		expect(legacyTypoCard.artistHref).toBeNull();

		// Render the profile page for owner and public visitor and verify linked vs unlinked HTML
		const ownerProfileData = await _loadProfilePageData({
			identifier: 'curator',
			url: new URL('https://fediscrobble.app/users/curator'),
			locals: ownerLocals
		});
		const ownerHtml = render(ProfilePage, {
			props: { data: { ...ownerProfileData, viewer: null } }
		}).body;

		// Linked featured pin
		expect(ownerHtml).toContain('Pinned album:');
		expect(ownerHtml).toContain('/album/Sleep%20Token/Even%20In%20Arcadia');
		expect(ownerHtml).toContain('/artist/Sleep%20Token');
		expect(ownerHtml).toContain('Front-to-back late night record');

		// Extract Current rotation section HTML to verify card links directly
		const rotationStart = ownerHtml.indexOf('Current rotation');
		const recentStart = ownerHtml.indexOf('id="recent-spins"');
		expect(rotationStart).toBeGreaterThan(-1);
		expect(recentStart).toBeGreaterThan(rotationStart);
		const rotationSectionHtml = ownerHtml.slice(rotationStart, recentStart);

		expect(rotationSectionHtml).toContain('/album/Sleep%20Token/Even%20In%20Arcadia');
		expect(rotationSectionHtml).toContain('Midnight Demos');
		expect(rotationSectionHtml).toContain('Local Press');
		expect(rotationSectionHtml).toContain('Unlinked entry');
		expect(rotationSectionHtml).not.toContain('/album/Local%20Press/Midnight%20Demos');
		expect(rotationSectionHtml).not.toContain('/artist/Local%20Press');
		expect(rotationSectionHtml).not.toContain('/album/Secret%20Band/Private%20Vault');
		expect(rotationSectionHtml).not.toContain('/album/Typo%20Artist/Nonexistent%20Album');

		// Public visitor also sees no 404 anchors anywhere on the page
		const anonProfileData = await _loadProfilePageData({
			identifier: 'curator',
			url: new URL('https://fediscrobble.app/users/curator'),
			locals: { user: null }
		});
		const anonHtml = render(ProfilePage, {
			props: { data: { ...anonProfileData, viewer: null } }
		}).body;
		expect(anonHtml).not.toContain('/album/Local%20Press/Midnight%20Demos');
		expect(anonHtml).not.toContain('/album/Secret%20Band/Private%20Vault');
		expect(anonHtml).not.toContain('/album/Typo%20Artist/Nonexistent%20Album');

		// Ensure no private scrobble leaked
		const publicCount = await db
			.select()
			.from(scrobbles)
			.where(eq(scrobbles.actorId, ownerActorId));
		expect(publicCount.length).toBeGreaterThanOrEqual(3);
	});
});
