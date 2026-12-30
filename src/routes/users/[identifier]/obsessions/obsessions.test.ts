import { beforeAll, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import { eq } from 'drizzle-orm';
import { db } from '#lib/server/db';
import { actors, apFollows, localAccounts, obsessions } from '#lib/server/db/schema';
import { clearActorObsession, setActorObsession } from '#lib/server/reports';
import { _loadProfilePageData } from '../+page.server';
import ProfilePage from '../+page.svelte';
import { _loadObsessionsPageData } from './+page.server';
import ObsessionsPage from './+page.svelte';
import { load as shortObsessionsLoad } from '../../../@[identifier]/obsessions/+page.server';

vi.mock('$app/state', () => ({
	page: {
		url: new URL('https://fediscrobble.app/users/obsession_owner/obsessions'),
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
let followerActorId: string;
let strangerActorId: string;
let ownerLocals: App.Locals;
let followerLocals: App.Locals;
let strangerLocals: App.Locals;
const anonLocals = { user: null } as unknown as App.Locals;

beforeAll(async () => {
	const [ownerActor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/obsession_owner',
			handle: '@obsession_owner@fediscrobble.app',
			displayName: 'Obsession Owner',
			summary: 'Late-night crate digger.',
			isLocal: true
		})
		.returning();
	ownerActorId = ownerActor.id;

	const [ownerAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: ownerActorId,
			username: 'obsession_owner',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@obsession_owner',
			accessToken: 'dummy-obs-owner'
		})
		.returning();
	ownerLocals = { user: { actor: ownerActor, account: ownerAccount } };

	const [followerActor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/obsession_follower',
			handle: '@obsession_follower@fediscrobble.app',
			displayName: 'Obsession Follower',
			isLocal: true
		})
		.returning();
	followerActorId = followerActor.id;

	const [followerAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: followerActorId,
			username: 'obsession_follower',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@obsession_follower',
			accessToken: 'dummy-obs-follower'
		})
		.returning();
	followerLocals = { user: { actor: followerActor, account: followerAccount } };

	const [strangerActor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/obsession_stranger',
			handle: '@obsession_stranger@fediscrobble.app',
			displayName: 'Obsession Stranger',
			isLocal: true
		})
		.returning();
	strangerActorId = strangerActor.id;

	const [strangerAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: strangerActorId,
			username: 'obsession_stranger',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@obsession_stranger',
			accessToken: 'dummy-obs-stranger'
		})
		.returning();
	strangerLocals = { user: { actor: strangerActor, account: strangerAccount } };

	await db.insert(apFollows).values({
		followerActorId,
		targetActorId: ownerActorId,
		state: 'accepted'
	});
});

describe('Profile obsession card and /obsessions history route', () => {
	it('renders an empty state with next steps when no obsessions exist', async () => {
		await db.delete(obsessions).where(eq(obsessions.actorId, ownerActorId));

		const ownerData = await _loadObsessionsPageData({
			identifier: 'obsession_owner',
			locals: ownerLocals
		});
		expect(ownerData.active).toBeNull();
		expect(ownerData.history).toEqual([]);

		const ownerHtml = render(ObsessionsPage, {
			props: { data: { ...ownerData, viewer: null, publicOrigin: 'https://fediscrobble.app' } }
		}).body;
		expect(ownerHtml).toContain('You have not set any track obsessions yet.');
		expect(ownerHtml).toContain('Set as obsession');

		const anonData = await _loadObsessionsPageData({
			identifier: 'obsession_owner',
			locals: anonLocals
		});
		const anonHtml = render(ObsessionsPage, {
			props: { data: { ...anonData, viewer: null, publicOrigin: 'https://fediscrobble.app' } }
		}).body;
		expect(anonHtml).toContain('Obsession Owner has no visible obsessions yet.');
	});

	it('keeps the profile obsession card visible alongside a manual featured pin without duplicating mirrored pins', async () => {
		await db.delete(obsessions).where(eq(obsessions.actorId, ownerActorId));

		const manualPin = {
			type: 'album',
			title: 'Manual Featured Album',
			subtitle: 'Manual Artist'
		};
		await db
			.update(actors)
			.set({ featuredItemJson: JSON.stringify(manualPin) })
			.where(eq(actors.id, ownerActorId));

		setActorObsession(ownerActorId, {
			artist: 'Radiohead',
			track: 'Jigsaw Falling Into Place',
			album: 'In Rainbows',
			reason: 'Late-night drive staple',
			visibility: 'public'
		});

		const profileWithManualPin = await _loadProfilePageData({
			identifier: 'obsession_owner',
			url: new URL('https://fediscrobble.app/users/obsession_owner'),
			locals: ownerLocals
		});
		expect(profileWithManualPin.featured?.title).toBe('Manual Featured Album');
		expect(profileWithManualPin.activeObsession?.track).toBe('Jigsaw Falling Into Place');

		const htmlWithManualPin = render(ProfilePage, {
			props: { data: { ...profileWithManualPin, viewer: null } }
		}).body;
		expect(htmlWithManualPin).toContain('Pinned album:');
		expect(htmlWithManualPin).toContain('Manual Featured Album');
		expect(htmlWithManualPin).toContain('Current obsession');
		expect(htmlWithManualPin).toContain('Jigsaw Falling Into Place');
		expect(htmlWithManualPin).toContain('Late-night drive staple');
		expect(htmlWithManualPin).toContain('End obsession');
		expect(htmlWithManualPin).toContain('View history');

		// Now clear manual pin so obsession mirrors into featuredItemJson; verify no duplicate Pinned track line
		clearActorObsession(ownerActorId);
		await db.update(actors).set({ featuredItemJson: null }).where(eq(actors.id, ownerActorId));

		setActorObsession(ownerActorId, {
			artist: 'Burial',
			track: 'Archangel',
			album: 'Untrue',
			reason: 'Rainy walk home',
			visibility: 'public'
		});

		const profileMirrored = await _loadProfilePageData({
			identifier: 'obsession_owner',
			url: new URL('https://fediscrobble.app/users/obsession_owner'),
			locals: anonLocals
		});
		expect(profileMirrored.activeObsession?.track).toBe('Archangel');

		const htmlMirrored = render(ProfilePage, {
			props: { data: { ...profileMirrored, viewer: null } }
		}).body;
		expect(htmlMirrored).toContain('Current obsession');
		expect(htmlMirrored).toContain('Archangel');
		expect(htmlMirrored).not.toContain('Pinned track:');
		expect(htmlMirrored).not.toContain('End obsession');
	});

	it('enforces followers-only visibility boundaries on both profile and /obsessions history routes', async () => {
		await db.delete(obsessions).where(eq(obsessions.actorId, ownerActorId));
		await db.update(actors).set({ featuredItemJson: null }).where(eq(actors.id, ownerActorId));

		// Past public obsession
		setActorObsession(ownerActorId, {
			artist: 'Portishead',
			track: 'Roads',
			album: 'Dummy',
			reason: 'Public past obsession',
			visibility: 'public'
		});

		// Past followers-only obsession (replaces Roads)
		setActorObsession(ownerActorId, {
			artist: 'Talk Talk',
			track: 'I Believe in You',
			album: 'Spirit of Eden',
			reason: 'Secret past obsession',
			visibility: 'followers'
		});

		// Active followers-only obsession (replaces Talk Talk)
		setActorObsession(ownerActorId, {
			artist: 'Cocteau Twins',
			track: 'Cherry-Coloured Funk',
			album: 'Heaven or Las Vegas',
			reason: 'Secret active obsession',
			visibility: 'followers'
		});

		// Anonymous visitor sees neither active nor followers-only history, only public past obsession
		const anonProfile = await _loadProfilePageData({
			identifier: 'obsession_owner',
			url: new URL('https://fediscrobble.app/users/obsession_owner'),
			locals: anonLocals
		});
		expect(anonProfile.activeObsession).toBeNull();

		const anonHistory = await _loadObsessionsPageData({
			identifier: 'obsession_owner',
			locals: anonLocals
		});
		expect(anonHistory.active).toBeNull();
		expect(anonHistory.history.map((h) => h.track)).toEqual(['Roads']);

		// Non-follower signed-in user also cannot see followers-only entries
		const strangerHistory = await _loadObsessionsPageData({
			identifier: 'obsession_owner',
			locals: strangerLocals
		});
		expect(strangerHistory.active).toBeNull();
		expect(strangerHistory.history.map((h) => h.track)).toEqual(['Roads']);

		// Accepted follower CAN see active and past followers-only obsessions
		const followerProfile = await _loadProfilePageData({
			identifier: 'obsession_owner',
			url: new URL('https://fediscrobble.app/users/obsession_owner'),
			locals: followerLocals
		});
		expect(followerProfile.activeObsession?.track).toBe('Cherry-Coloured Funk');

		const followerHistory = await _loadObsessionsPageData({
			identifier: 'obsession_owner',
			locals: followerLocals
		});
		expect(followerHistory.active?.track).toBe('Cherry-Coloured Funk');
		expect(followerHistory.history.map((h) => h.track)).toEqual(['I Believe in You', 'Roads']);

		// /@[identifier]/obsessions delegates identically
		const shortHistory = (await shortObsessionsLoad({
			params: { identifier: 'obsession_owner' },
			locals: ownerLocals
		} as Parameters<typeof shortObsessionsLoad>[0])) as Awaited<
			ReturnType<typeof _loadObsessionsPageData>
		>;
		expect(shortHistory.active?.track).toBe('Cherry-Coloured Funk');
		expect(shortHistory.history).toHaveLength(2);

		const renderedHistory = render(ObsessionsPage, {
			props: { data: { ...shortHistory, viewer: null, publicOrigin: 'https://fediscrobble.app' } }
		}).body;
		expect(renderedHistory).toContain('Current obsession');
		expect(renderedHistory).toContain('Cherry-Coloured Funk');
		expect(renderedHistory).toContain('Obsession history');
		expect(renderedHistory).toContain('2 past obsessions');
		expect(renderedHistory).toContain('I Believe in You');
		expect(renderedHistory).toContain('Roads');
		expect(renderedHistory).toContain('Ended early');
	});

	it('wires active obsession state into ListenDetailCard with modal trigger instead of bare PUT', async () => {
		const ListenDetailCard = (await import('#lib/components/ListenDetailCard.svelte')).default;
		const html = render(ListenDetailCard, {
			props: {
				listen: {
					id: 'scrobble-1',
					track: 'Cherry-Coloured Funk',
					artist: 'Cocteau Twins',
					album: 'Heaven or Las Vegas',
					album_artist: null,
					duration_ms: 192000,
					listened_at: new Date().toISOString(),
					updated_at: null,
					visibility: 'public',
					source: 'web',
					media_player: null,
					origin_url: null,
					recording_mbid: null,
					release_mbid: null,
					track_mbid: null,
					artist_mbids: [],
					isrc: null,
					cover_url: null,
					permalink_url: 'https://fediscrobble.app/users/obsession_owner/listens/scrobble-1',
					ap_activity_uri: null,
					atproto_uri: null,
					loved_by_viewer: false,
					actor: {
						id: ownerActorId,
						username: 'obsession_owner',
						handle: '@obsession_owner@fediscrobble.app',
						display_name: 'Obsession Owner',
						avatar_url: null,
						uri: 'https://fediscrobble.app/users/obsession_owner',
						is_local: true,
						instance_domain: 'mastodon.social'
					}
				},
				isOwner: true,
				backHref: '/users/obsession_owner',
				backLabel: 'Obsession Owner',
				viewerObsession: {
					id: 'obs-active',
					track: 'Cherry-Coloured Funk',
					artist: 'Cocteau Twins',
					album: 'Heaven or Las Vegas',
					normalized_track_key: 'cocteau twins::cherry-coloured funk',
					recording_mbid: null,
					reason: 'Velvet warmth',
					visibility: 'public',
					started_at: new Date().toISOString(),
					expires_at: new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString(),
					ended_at: null,
					active: true
				}
			}
		}).body;

		expect(html).toContain('Current obsession');
		expect(html).toContain('aria-pressed="true"');
	});
});
