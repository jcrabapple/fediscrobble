import { beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { actors, apiTokens, localAccounts } from './db/schema';
import { hashScrobbleToken } from './auth';
import {
	addActorEntityTags,
	buildEntityTagKey,
	cleanTagDisplay,
	getActorEntityTags,
	getActorTagCloud,
	getEntityPersonalTags,
	getGlobalTagCloud,
	getTagDetail,
	normalizeTagName,
	removeActorEntityTag,
	searchTags
} from './tags';
import { tagHref, userTagHref } from '#lib/entity-urls';
import { load as loadSearchPage } from '../../routes/search/+page.server';
import {
	DELETE as deleteTagApi,
	GET as getTagApi,
	POST as postTagApi
} from '../../routes/api/tags/+server';
import { GET as getTagDetailApi } from '../../routes/api/v1/tags/[tag]/+server';
import { GET as getGlobalTagsApi } from '../../routes/api/v1/tags/+server';
import { GET as getMobileTagsApi } from '../../routes/api/v1/mobile/tags/+server';
import { GET as getActorTagsApi } from '../../routes/api/v1/actors/[handle]/tags/+server';

let aliceId: string;
let bobId: string;
let aliceLocals: App.Locals;
const aliceToken = 'tok_tags_alice_123456';
const bobToken = 'tok_tags_bob_123456';

beforeAll(async () => {
	const [alice] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/tagsalice',
			handle: '@tagsalice@fediscrobble.app',
			displayName: 'Tag Alice',
			isLocal: true
		})
		.returning();
	aliceId = alice.id;
	const [aliceAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: aliceId,
			username: 'tagsalice',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@tagsalice',
			accessToken: 'tok-tags-alice'
		})
		.returning();
	await db.insert(apiTokens).values({
		actorId: aliceId,
		tokenHash: hashScrobbleToken(aliceToken),
		name: 'Tags Test'
	});
	aliceLocals = { user: { actor: alice, account: aliceAccount } };

	const [bob] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/tagsbob',
			handle: '@tagsbob@fediscrobble.app',
			displayName: 'Tag Bob',
			isLocal: true
		})
		.returning();
	bobId = bob.id;
	await db.insert(localAccounts).values({
		actorId: bobId,
		username: 'tagsbob',
		instanceDomain: 'mastodon.social',
		mastodonActorUri: 'https://mastodon.social/@tagsbob',
		accessToken: 'tok-tags-bob'
	});
	await db.insert(apiTokens).values({
		actorId: bobId,
		tokenHash: hashScrobbleToken(bobToken),
		name: 'Tags Test Bob'
	});
});

describe('personal tags, tag clouds and visibility (PC-3)', () => {
	it('normalizes tag names and rejects blank or oversized tags', () => {
		expect(normalizeTagName('  Shoegaze  ')).toBe('shoegaze');
		expect(normalizeTagName('Post Rock')).toBe('post-rock');
		expect(normalizeTagName('dream_pop')).toBe('dream-pop');
		expect(normalizeTagName('--')).toBe('');
		expect(cleanTagDisplay('   ')).toBeNull();
		expect(cleanTagDisplay('x'.repeat(49))).toBeNull();
		expect(cleanTagDisplay('  Ok Computer  ')).toBe('Ok Computer');
	});

	it('builds normalized entity keys per entity type', () => {
		const artist = buildEntityTagKey({ entityType: 'artist', artist: 'Björk' });
		const album = buildEntityTagKey({ entityType: 'album', artist: 'Björk', album: 'Homogenic' });
		const track = buildEntityTagKey({ entityType: 'track', artist: 'Björk', track: 'Jóga' });
		expect(artist?.normalizedKey).toBeTruthy();
		expect(album?.normalizedKey).toBeTruthy();
		expect(track?.normalizedKey).toBeTruthy();
		expect(buildEntityTagKey({ entityType: 'album', artist: 'Björk', album: '' })).toBeNull();
	});

	it('enforces per-request, per-entity and length limits', () => {
		expect(() =>
			addActorEntityTags({
				actorId: aliceId,
				entityType: 'artist',
				artist: 'Limit Artist',
				tags: Array.from({ length: 11 }, (_, i) => `tag${i}`)
			})
		).toThrow(/at most 10 tags/);

		expect(() =>
			addActorEntityTags({
				actorId: aliceId,
				entityType: 'artist',
				artist: 'Limit Artist',
				tags: ['x'.repeat(60)]
			})
		).toThrow(/1 to 48/);

		expect(() =>
			addActorEntityTags({
				actorId: aliceId,
				entityType: 'artist',
				artist: 'Cap Artist',
				tags: Array.from({ length: 10 }, (_, i) => `cap${i}`)
			})
		).not.toThrow();
		expect(() =>
			addActorEntityTags({
				actorId: aliceId,
				entityType: 'artist',
				artist: 'Cap Artist',
				tags: Array.from({ length: 9 }, (_, i) => `more${i}`)
			})
		).not.toThrow();
		expect(() =>
			addActorEntityTags({
				actorId: aliceId,
				entityType: 'artist',
				artist: 'Cap Artist',
				tags: ['one-too-many', 'two-too-many']
			})
		).toThrow(/Up to 20 tags/);
	});

	it('restricts global clouds and tag pages to public tags while keeping unlisted on direct views', async () => {
		addActorEntityTags({
			actorId: aliceId,
			entityType: 'artist',
			artist: 'Visibility Artist',
			tags: ['visible-tag'],
			visibility: 'public'
		});
		addActorEntityTags({
			actorId: aliceId,
			entityType: 'artist',
			artist: 'Visibility Artist',
			tags: ['unlisted-tag'],
			visibility: 'unlisted'
		});
		addActorEntityTags({
			actorId: aliceId,
			entityType: 'artist',
			artist: 'Visibility Artist',
			tags: ['followers-tag'],
			visibility: 'followers'
		});

		const cloud = await getGlobalTagCloud({ limit: 200 });
		const cloudNames = cloud.tags.map((t) => t.normalized_tag);
		expect(cloudNames).toContain('visible-tag');
		expect(cloudNames).not.toContain('unlisted-tag');
		expect(cloudNames).not.toContain('followers-tag');

		const unlistedDetail = await getTagDetail('unlisted-tag');
		expect(unlistedDetail.total_count).toBe(0);
		const followersDetail = await getTagDetail('followers-tag');
		expect(followersDetail.total_count).toBe(0);

		const publicDetail = await getTagDetail('visible-tag');
		expect(publicDetail.total_count).toBe(1);
		expect(publicDetail.items[0]?.entity_type).toBe('artist');

		// Community entity tags show public only; owner sees their own unlisted/followers tags
		const built = buildEntityTagKey({ entityType: 'artist', artist: 'Visibility Artist' })!;
		const direct = await getEntityPersonalTags({
			entityType: 'artist',
			normalizedEntityKey: built.normalizedKey,
			viewerActorId: null
		});
		const directNames = direct.userTags.map((t) => t.tag);
		expect(directNames).toContain('visible-tag');
		expect(directNames).not.toContain('unlisted-tag');
		expect(directNames).not.toContain('followers-tag');
		expect(direct.viewerTags).toBeNull();

		// Owner sees their own followers-only tag
		const ownerView = await getEntityPersonalTags({
			entityType: 'artist',
			normalizedEntityKey: built.normalizedKey,
			viewerActorId: aliceId
		});
		expect(ownerView.viewerTags).toContain('followers-tag');
	});

	it('scopes actor tag clouds for strangers vs owner/followers', async () => {
		const strangerCloud = await getActorTagCloud(aliceId, { limit: 200 });
		const strangerNames = strangerCloud.tags.map((t) => t.normalized_tag);
		expect(strangerNames).toContain('visible-tag');
		expect(strangerNames).toContain('unlisted-tag');
		expect(strangerNames).not.toContain('followers-tag');

		const ownerCloud = await getActorTagCloud(aliceId, {
			limit: 200,
			includeAllVisibilitiesForOwner: true
		});
		expect(ownerCloud.tags.map((t) => t.normalized_tag)).toContain('followers-tag');
	});

	it('removes tags idempotently and reports current actor tags', () => {
		addActorEntityTags({
			actorId: aliceId,
			entityType: 'track',
			artist: 'Removal Artist',
			track: 'Removal Track',
			tags: ['keep-me', 'drop-me']
		});
		const before = getActorEntityTags({
			actorId: aliceId,
			entityType: 'track',
			artist: 'Removal Artist',
			track: 'Removal Track'
		});
		expect(before.tags).toEqual(['drop-me', 'keep-me']);

		const after = removeActorEntityTag({
			actorId: aliceId,
			entityType: 'track',
			artist: 'Removal Artist',
			track: 'Removal Track',
			tag: 'Drop Me'
		});
		expect(after).toEqual(['keep-me']);

		const again = removeActorEntityTag({
			actorId: aliceId,
			entityType: 'track',
			artist: 'Removal Artist',
			track: 'Removal Track',
			tag: 'drop-me'
		});
		expect(again).toEqual(['keep-me']);
	});

	it('exposes web, mobile and public tag APIs with correct auth and cache headers', async () => {
		const unauth = await postTagApi({
			locals: { user: null },
			request: new Request('https://fediscrobble.app/api/tags', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ entity_type: 'artist', artist: 'API Artist', tags: ['api-tag'] })
			})
		} as Parameters<typeof postTagApi>[0]);
		expect(unauth.status).toBe(401);

		const post = await postTagApi({
			locals: aliceLocals,
			request: new Request('https://fediscrobble.app/api/tags', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					entity_type: 'artist',
					artist: 'API Artist',
					tags: ['api-tag'],
					visibility: 'public'
				})
			})
		} as Parameters<typeof postTagApi>[0]);
		expect(post.status).toBe(200);
		expect(((await post.json()) as { tags: string[] }).tags).toEqual(['api-tag']);

		const getOwn = await getTagApi({
			locals: aliceLocals,
			url: new URL('https://fediscrobble.app/api/tags?entity_type=artist&artist=API%20Artist')
		} as Parameters<typeof getTagApi>[0]);
		expect(getOwn.status).toBe(200);
		expect(((await getOwn.json()) as { tags: string[] }).tags).toEqual(['api-tag']);

		const del = await deleteTagApi({
			locals: aliceLocals,
			request: new Request('https://fediscrobble.app/api/tags', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ entity_type: 'artist', artist: 'API Artist', tag: 'api-tag' })
			})
		} as Parameters<typeof deleteTagApi>[0]);
		expect(del.status).toBe(200);
		expect(((await del.json()) as { tags: string[] }).tags).toEqual([]);

		const publicDetail = await getTagDetailApi({
			params: { tag: 'visible-tag' },
			url: new URL('https://fediscrobble.app/api/v1/tags/visible-tag')
		} as Parameters<typeof getTagDetailApi>[0]);
		expect(publicDetail.status).toBe(200);
		expect(publicDetail.headers.get('access-control-allow-origin')).toBe('*');

		const hiddenDetail = await getTagDetailApi({
			params: { tag: 'followers-tag' },
			url: new URL('https://fediscrobble.app/api/v1/tags/followers-tag')
		} as Parameters<typeof getTagDetailApi>[0]);
		expect(hiddenDetail.status).toBe(404);

		const globalRes = await getGlobalTagsApi({
			url: new URL('https://fediscrobble.app/api/v1/tags?limit=200')
		} as Parameters<typeof getGlobalTagsApi>[0]);
		expect(globalRes.status).toBe(200);
		const globalBody = (await globalRes.json()) as { tags: Array<{ normalized_tag: string }> };
		expect(globalBody.tags.some((t) => t.normalized_tag === 'followers-tag')).toBe(false);

		// Mobile: missing token is 401 AND carries private, no-store
		const mobileUnauth = await getMobileTagsApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/tags'),
			url: new URL('https://fediscrobble.app/api/v1/mobile/tags')
		} as Parameters<typeof getMobileTagsApi>[0]);
		expect(mobileUnauth.status).toBe(401);
		expect(mobileUnauth.headers.get('cache-control')).toBe('private, no-store');

		const mobileAuthed = await getMobileTagsApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/tags', {
				headers: { Authorization: `Token ${aliceToken}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/tags?limit=200')
		} as Parameters<typeof getMobileTagsApi>[0]);
		expect(mobileAuthed.status).toBe(200);
		expect(mobileAuthed.headers.get('cache-control')).toBe('private, no-store');

		// Public actor tags endpoint: followers-only tag hidden from anonymous caller
		const actorTagsAnon = await getActorTagsApi({
			params: { handle: 'tagsalice' },
			request: new Request('https://fediscrobble.app/api/v1/actors/tagsalice/tags?limit=200'),
			url: new URL('https://fediscrobble.app/api/v1/actors/tagsalice/tags?limit=200'),
			locals: { user: null }
		} as Parameters<typeof getActorTagsApi>[0]);
		expect(actorTagsAnon.status).toBe(200);
		const anonBody = (await actorTagsAnon.json()) as { tags: Array<{ normalized_tag: string }> };
		expect(anonBody.tags.some((t) => t.normalized_tag === 'followers-tag')).toBe(false);
	});

	it('normalizes tag URLs via shared helpers and routes scope=me search tags to profile filter', async () => {
		expect(tagHref('  Dream_Pop  ')).toBe('/tag/dream-pop');
		expect(tagHref('Post Rock')).toBe('/tag/post-rock');
		expect(tagHref('---')).toBe('/tags');
		expect(userTagHref('tagsalice', 'Followers_Tag')).toBe(
			'/users/tagsalice/tags?tag=followers-tag'
		);

		const globalMatches = await searchTags({ query: 'visible-tag', scope: 'global' });
		expect(globalMatches).toEqual([{ tag: 'visible-tag', count: 1, url: '/tag/visible-tag' }]);

		// Global search never exposes unlisted or followers-only tags
		expect(await searchTags({ query: 'unlisted-tag', scope: 'global' })).toEqual([]);
		expect(await searchTags({ query: 'followers-tag', scope: 'global' })).toEqual([]);

		// scope=me links to signed-in listener's profile tag filter so unlisted/followers tags open cleanly
		const meUnlisted = await searchTags({
			query: 'unlisted-tag',
			scope: 'me',
			viewerActorId: aliceId
		});
		expect(meUnlisted).toEqual([
			{ tag: 'unlisted-tag', count: 1, url: '/users/tagsalice/tags?tag=unlisted-tag' }
		]);

		const meFollowers = await searchTags({
			query: 'followers-tag',
			scope: 'me',
			viewerActorId: aliceId
		});
		expect(meFollowers).toEqual([
			{ tag: 'followers-tag', count: 1, url: '/users/tagsalice/tags?tag=followers-tag' }
		]);

		// /search page load supports type=tags in both global and me scopes
		const globalSearchData = (await loadSearchPage({
			url: new URL('https://fediscrobble.app/search?q=visible-tag&type=tags'),
			locals: { user: null }
		} as Parameters<typeof loadSearchPage>[0])) as {
			type: string;
			results: { tags: Array<{ tag: string; url: string }> } | null;
		};
		expect(globalSearchData.type).toBe('tags');
		expect(globalSearchData.results?.tags).toEqual([
			{ tag: 'visible-tag', count: 1, url: '/tag/visible-tag' }
		]);

		const meSearchData = (await loadSearchPage({
			url: new URL('https://fediscrobble.app/search?q=followers-tag&type=tags&scope=me'),
			locals: aliceLocals
		} as Parameters<typeof loadSearchPage>[0])) as {
			type: string;
			scope: string;
			results: { tags: Array<{ tag: string; url: string }> } | null;
		};
		expect(meSearchData.type).toBe('tags');
		expect(meSearchData.scope).toBe('me');
		expect(meSearchData.results?.tags).toEqual([
			{ tag: 'followers-tag', count: 1, url: '/users/tagsalice/tags?tag=followers-tag' }
		]);
	});
});
