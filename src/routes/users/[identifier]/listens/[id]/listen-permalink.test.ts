import { beforeAll, describe, expect, it } from 'vitest';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { db } from '#lib/server/db';
import { actors, apFollows, localAccounts, scrobbles } from '#lib/server/db/schema';
import { hashScrobbleToken } from '#lib/server/auth';
import { federation } from '#lib/server/federation';
import { recordScrobble } from '#lib/server/scrobble';
import { guardedFedifyHandle, preFedifyHandle } from '../../../../../hooks.server';
import {
	GET as getListenApi,
	OPTIONS as optionsListenApi
} from '../../../../api/v1/listens/[id]/+server';
import { _loadListenResolverPage } from '../../../../listen/[actor]/[rkey]/+page.server';
import { _loadListenPermalinkPage, actions as usersListenActions } from './+page.server';
import { actions as shortListenActions } from '../../../../@[identifier]/listens/[id]/+page.server';

let ownerActorId: string;
let followerActorId: string;
let strangerActorId: string;
let atprotoActorId: string;

let ownerLocals: App.Locals;
let followerLocals: App.Locals;
let strangerLocals: App.Locals;
const anonLocals = { user: null } as unknown as App.Locals;

let publicScrobbleId: string;
let unlistedScrobbleId: string;
let followersScrobbleId: string;
let deleteTargetId: string;
let atprotoScrobbleId: string;

const followerToken = 'tok_listen_follower_456';

function makeFormRequest(fields: Record<string, string>, url: string) {
	return new Request(url, {
		method: 'POST',
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			origin: 'https://fediscrobble.app'
		},
		body: new URLSearchParams(fields)
	});
}

beforeAll(async () => {
	const [owner] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/permowner',
			handle: '@permowner@fediscrobble.app',
			displayName: 'Permalink Owner',
			isLocal: true
		})
		.returning();
	ownerActorId = owner.id;
	const [ownerAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: ownerActorId,
			username: 'permowner',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@permowner',
			accessToken: 'tok-perm-owner'
		})
		.returning();
	ownerLocals = { user: { actor: owner, account: ownerAccount } };

	const [follower] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/permfollower',
			handle: '@permfollower@fediscrobble.app',
			displayName: 'Permalink Follower',
			isLocal: true
		})
		.returning();
	followerActorId = follower.id;
	const [followerAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: followerActorId,
			username: 'permfollower',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@permfollower',
			accessToken: 'tok-perm-follower',
			scrobbleTokenHash: hashScrobbleToken(followerToken)
		})
		.returning();
	followerLocals = { user: { actor: follower, account: followerAccount } };

	await db.insert(apFollows).values({
		followerActorId,
		targetActorId: ownerActorId,
		state: 'accepted'
	});

	const [stranger] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/permstranger',
			handle: '@permstranger@fediscrobble.app',
			displayName: 'Permalink Stranger',
			isLocal: true
		})
		.returning();
	strangerActorId = stranger.id;
	const [strangerAccount] = await db
		.insert(localAccounts)
		.values({
			actorId: strangerActorId,
			username: 'permstranger',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@permstranger',
			accessToken: 'tok-perm-stranger'
		})
		.returning();
	strangerLocals = { user: { actor: stranger, account: strangerAccount } };

	const [atActor] = await db
		.insert(actors)
		.values({
			uri: 'at://did:plc:permatproto123',
			handle: '@sky.bsky.social@atproto',
			displayName: 'Sky Listener',
			isLocal: false
		})
		.returning();
	atprotoActorId = atActor.id;

	const pubRes = await recordScrobble(ownerActorId, {
		artistName: 'Stereolab',
		trackName: 'French Disko',
		albumName: 'Switched On',
		visibility: 'public',
		listenedAt: new Date('2026-12-21T18:00:00Z'),
		skipFederation: true,
		skipStream: true
	});
	publicScrobbleId = pubRes.scrobbleId!;

	const unlistRes = await recordScrobble(ownerActorId, {
		artistName: 'Portishead',
		trackName: 'Glory Box',
		albumName: 'Dummy',
		visibility: 'unlisted',
		listenedAt: new Date('2026-12-21T18:10:00Z'),
		skipFederation: true,
		skipStream: true
	});
	unlistedScrobbleId = unlistRes.scrobbleId!;

	const folRes = await recordScrobble(ownerActorId, {
		artistName: 'Private Artist',
		trackName: 'Followers Track',
		albumName: 'Private LP',
		visibility: 'followers',
		listenedAt: new Date('2026-12-21T18:20:00Z'),
		skipFederation: true,
		skipStream: true
	});
	followersScrobbleId = folRes.scrobbleId!;

	const delRes = await recordScrobble(ownerActorId, {
		artistName: 'Delete Band',
		trackName: 'Delete Track',
		albumName: 'Delete LP',
		visibility: 'public',
		listenedAt: new Date('2026-12-21T18:30:00Z'),
		skipFederation: true,
		skipStream: true
	});
	deleteTargetId = delRes.scrobbleId!;

	const atRes = await recordScrobble(atprotoActorId, {
		artistName: 'Teal Artist',
		trackName: 'Teal Song',
		albumName: 'Teal Album',
		visibility: 'unlisted',
		source: 'atproto',
		atprotoUri: 'at://did:plc:permatproto123/fm.teal.alpha.feed.play/rkeyalpha77',
		listenedAt: new Date('2026-12-21T19:00:00Z'),
		skipFederation: true,
		skipStream: true
	});
	atprotoScrobbleId = atRes.scrobbleId!;
});

describe('Single-listen permalinks, visibility, ATProto resolver, and Fedify hooks', () => {
	it('enforces identical 404 on missing and unauthorized followers-only listens across API and page loaders', async () => {
		const preflight = await optionsListenApi({} as Parameters<typeof optionsListenApi>[0]);
		expect(preflight.status).toBe(204);

		// Public listen readable anonymously
		const pubRes = await getListenApi({
			params: { id: publicScrobbleId },
			url: new URL(`https://fediscrobble.app/api/v1/listens/${publicScrobbleId}`),
			request: new Request(`https://fediscrobble.app/api/v1/listens/${publicScrobbleId}`),
			locals: anonLocals
		} as Parameters<typeof getListenApi>[0]);
		expect(pubRes.status).toBe(200);
		expect(pubRes.headers.get('cache-control')).toBe('public, max-age=60');

		// Unlisted listen readable via direct permalink
		const unlistPage = await _loadListenPermalinkPage({
			identifier: 'permowner',
			id: unlistedScrobbleId,
			url: new URL(`https://fediscrobble.app/users/permowner/listens/${unlistedScrobbleId}`),
			locals: anonLocals
		});
		expect(unlistPage.listen.track).toBe('Glory Box');

		// Followers-only listen returns 404 for anonymous and non-follower callers
		const anonFolApi = await getListenApi({
			params: { id: followersScrobbleId },
			url: new URL(`https://fediscrobble.app/api/v1/listens/${followersScrobbleId}`),
			request: new Request(`https://fediscrobble.app/api/v1/listens/${followersScrobbleId}`),
			locals: anonLocals
		} as Parameters<typeof getListenApi>[0]);
		expect(anonFolApi.status).toBe(404);

		const strangerFolApi = await getListenApi({
			params: { id: followersScrobbleId },
			url: new URL(`https://fediscrobble.app/api/v1/listens/${followersScrobbleId}`),
			request: new Request(`https://fediscrobble.app/api/v1/listens/${followersScrobbleId}`),
			locals: strangerLocals
		} as Parameters<typeof getListenApi>[0]);
		expect(strangerFolApi.status).toBe(404);

		await expect(
			_loadListenPermalinkPage({
				identifier: 'permowner',
				id: followersScrobbleId,
				url: new URL(`https://fediscrobble.app/users/permowner/listens/${followersScrobbleId}`),
				locals: strangerLocals
			})
		).rejects.toSatisfy((err: unknown) => isHttpError(err, 404));

		// Accepted follower can read via session OR mobile Bearer token (with private, no-store cache header)
		const followerTokenApi = await getListenApi({
			params: { id: followersScrobbleId },
			url: new URL(`https://fediscrobble.app/api/v1/listens/${followersScrobbleId}`),
			request: new Request(`https://fediscrobble.app/api/v1/listens/${followersScrobbleId}`, {
				headers: { Authorization: `Bearer ${followerToken}` }
			}),
			locals: anonLocals
		} as Parameters<typeof getListenApi>[0]);
		expect(followerTokenApi.status).toBe(200);
		expect(followerTokenApi.headers.get('cache-control')).toBe('private, no-store');

		const followerPage = await _loadListenPermalinkPage({
			identifier: 'permowner',
			id: followersScrobbleId,
			url: new URL(`https://fediscrobble.app/users/permowner/listens/${followersScrobbleId}`),
			locals: followerLocals
		});
		expect(followerPage.listen.track).toBe('Followers Track');
	});

	it('resolves /listen/[actor]/[rkey] for local UUIDs (302) and ATProto DID+rkey (direct render)', async () => {
		await expect(
			_loadListenResolverPage({
				actor: 'permowner',
				rkey: publicScrobbleId,
				url: new URL(`https://fediscrobble.app/listen/permowner/${publicScrobbleId}`),
				locals: anonLocals
			})
		).rejects.toSatisfy(
			(err: unknown) =>
				isRedirect(err) &&
				err.status === 302 &&
				err.location === `/users/permowner/listens/${publicScrobbleId}`
		);

		const atResult = await _loadListenResolverPage({
			actor: 'did:plc:permatproto123',
			rkey: 'rkeyalpha77',
			url: new URL('https://fediscrobble.app/listen/did:plc:permatproto123/rkeyalpha77'),
			locals: anonLocals
		});
		expect(atResult.listen.id).toBe(atprotoScrobbleId);
		expect(atResult.listen.track).toBe('Teal Song');

		// Private listen via /listen/[actor]/[rkey] must 404 without redirecting
		await expect(
			_loadListenResolverPage({
				actor: 'permowner',
				rkey: followersScrobbleId,
				url: new URL(`https://fediscrobble.app/listen/permowner/${followersScrobbleId}`),
				locals: strangerLocals
			})
		).rejects.toSatisfy((err: unknown) => isHttpError(err, 404));
	});

	it('handles owner edit, love, and delete actions on /users and /@ listen permalinks', async () => {
		const unauthEdit = await usersListenActions.editScrobble({
			params: { identifier: 'permowner', id: publicScrobbleId },
			request: makeFormRequest(
				{ trackName: 'Nope', artistName: 'Nope', albumName: '' },
				`https://fediscrobble.app/users/permowner/listens/${publicScrobbleId}`
			),
			locals: anonLocals
		} as Parameters<typeof usersListenActions.editScrobble>[0]);
		expect(isActionFailure(unauthEdit)).toBe(true);
		if (isActionFailure(unauthEdit)) expect(unauthEdit.status).toBe(401);

		const editOk = await shortListenActions.editScrobble({
			params: { identifier: 'permowner', id: publicScrobbleId },
			request: makeFormRequest(
				{ trackName: 'French Disko (Edited)', artistName: 'Stereolab', albumName: 'Switched On' },
				`https://fediscrobble.app/@permowner/listens/${publicScrobbleId}`
			),
			locals: ownerLocals
		} as Parameters<typeof shortListenActions.editScrobble>[0]);
		expect(isActionFailure(editOk)).toBe(false);
		expect(editOk).toMatchObject({ ok: true, trackName: 'French Disko (Edited)' });

		const loveOk = await usersListenActions.toggleLove({
			params: { identifier: 'permowner', id: publicScrobbleId },
			request: makeFormRequest(
				{ score: '1' },
				`https://fediscrobble.app/users/permowner/listens/${publicScrobbleId}`
			),
			locals: ownerLocals
		} as Parameters<typeof usersListenActions.toggleLove>[0]);
		expect(isActionFailure(loveOk)).toBe(false);
		expect(loveOk).toMatchObject({ ok: true, loved: true });

		await expect(
			shortListenActions.deleteScrobble({
				params: { identifier: 'permowner', id: deleteTargetId },
				locals: ownerLocals
			} as Parameters<typeof shortListenActions.deleteScrobble>[0])
		).rejects.toSatisfy(
			(err: unknown) => isRedirect(err) && err.status === 303 && err.location === '/@permowner'
		);

		const [deleted] = await db.select().from(scrobbles).where(eq(scrobbles.id, deleteTargetId));
		expect(deleted).toBeUndefined();
	});

	it('supports PR #47 optional field clearing, self-excluding bulk edit, empty-album matching, and invalid ID rejection on listen permalinks', async () => {
		const recordingMbid = '8b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e';
		const isrc = 'GBAYE0601498';

		const primary = await recordScrobble(ownerActorId, {
			artistName: 'Permalink Bulk Artist',
			trackName: 'Permalink Bulk Track',
			albumName: '',
			albumArtist: 'Original Album Artist',
			recordingMbid,
			isrc,
			visibility: 'public',
			listenedAt: new Date('2026-12-21T20:00:00Z'),
			skipFederation: true,
			skipStream: true
		});
		const matchingEmptyAlbum = await recordScrobble(ownerActorId, {
			artistName: 'Permalink Bulk Artist',
			trackName: 'Permalink Bulk Track',
			albumName: '',
			albumArtist: 'Original Album Artist',
			recordingMbid,
			isrc,
			visibility: 'public',
			listenedAt: new Date('2026-12-21T20:05:00Z'),
			skipFederation: true,
			skipStream: true
		});
		const nonEmptyAlbum = await recordScrobble(ownerActorId, {
			artistName: 'Permalink Bulk Artist',
			trackName: 'Permalink Bulk Track',
			albumName: 'Distinct Album',
			albumArtist: 'Keep This Album Artist',
			visibility: 'public',
			listenedAt: new Date('2026-12-21T20:10:00Z'),
			skipFederation: true,
			skipStream: true
		});

		expect(primary.status).toBe('recorded');
		expect(matchingEmptyAlbum.status).toBe('recorded');
		expect(nonEmptyAlbum.status).toBe('recorded');

		// Invalid recordingMbid must fail with 400
		const invalidRes = await usersListenActions.editScrobble({
			params: { identifier: 'permowner', id: primary.scrobbleId! },
			request: makeFormRequest(
				{
					trackName: 'Permalink Bulk Track',
					artistName: 'Permalink Bulk Artist',
					albumName: '',
					recordingMbid: 'not-a-valid-uuid'
				},
				`https://fediscrobble.app/users/permowner/listens/${primary.scrobbleId!}`
			),
			locals: ownerLocals
		} as Parameters<typeof usersListenActions.editScrobble>[0]);
		expect(isActionFailure(invalidRes)).toBe(true);
		if (isActionFailure(invalidRes)) expect(invalidRes.status).toBe(400);

		// Clearing optional fields with applyToMatching=on updates only the matching empty-album sibling (excluding self)
		const clearAndBulkRes = await shortListenActions.editScrobble({
			params: { identifier: 'permowner', id: primary.scrobbleId! },
			request: makeFormRequest(
				{
					trackName: 'Permalink Bulk Track',
					artistName: 'Permalink Bulk Artist',
					albumName: '',
					albumArtist: '',
					recordingMbid: '',
					isrc: '',
					applyToMatching: 'on'
				},
				`https://fediscrobble.app/@permowner/listens/${primary.scrobbleId!}`
			),
			locals: ownerLocals
		} as Parameters<typeof shortListenActions.editScrobble>[0]);
		expect(isActionFailure(clearAndBulkRes)).toBe(false);
		expect(clearAndBulkRes).toMatchObject({
			action: 'editScrobble',
			ok: true,
			scrobbleId: primary.scrobbleId!,
			bulkUpdated: 1
		});

		const [updatedPrimary] = await db
			.select()
			.from(scrobbles)
			.where(eq(scrobbles.id, primary.scrobbleId!));
		const [updatedSibling] = await db
			.select()
			.from(scrobbles)
			.where(eq(scrobbles.id, matchingEmptyAlbum.scrobbleId!));
		const [untouchedOtherAlbum] = await db
			.select()
			.from(scrobbles)
			.where(eq(scrobbles.id, nonEmptyAlbum.scrobbleId!));

		expect(updatedPrimary.albumArtist).toBeNull();
		expect(updatedPrimary.recordingMbid).toBeNull();
		expect(updatedPrimary.isrc).toBeNull();

		expect(updatedSibling.albumArtist).toBeNull();
		expect(updatedSibling.recordingMbid).toBeNull();
		expect(updatedSibling.isrc).toBeNull();

		expect(untouchedOtherAlbum.albumName).toBe('Distinct Album');
		expect(untouchedOtherAlbum.albumArtist).toBe('Keep This Album Artist');
	});

	it('preserves Fedify ActivityPub Listen JSON-LD negotiation, redirects /@.../listens/..., and bypasses Fedify on POST', async () => {
		const apRes = await federation.fetch(
			new Request(`https://fediscrobble.app/users/permowner/listens/${publicScrobbleId}`, {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(apRes.status).toBe(200);
		const apJson = (await apRes.json()) as { type: string };
		expect(apJson.type).toBe('Listen');

		const privApRes = await federation.fetch(
			new Request(`https://fediscrobble.app/users/permowner/listens/${followersScrobbleId}`, {
				headers: { Accept: 'application/activity+json' }
			}),
			{ contextData: undefined }
		);
		expect(privApRes.status).toBe(404);

		// Hook: GET /@permowner/listens/<id> with Accept: application/activity+json -> 307 to /users/...
		const shortApRes = await preFedifyHandle({
			event: {
				request: new Request(`https://fediscrobble.app/@permowner/listens/${publicScrobbleId}`, {
					method: 'GET',
					headers: { Accept: 'application/activity+json' }
				}),
				url: new URL(`https://fediscrobble.app/@permowner/listens/${publicScrobbleId}`),
				locals: {} as App.Locals,
				cookies: {} as never
			} as unknown as Parameters<typeof preFedifyHandle>[0]['event'],
			resolve: () => Promise.resolve(new Response('html', { status: 200 }))
		});
		expect(shortApRes.status).toBe(307);
		expect(shortApRes.headers.get('location')).toContain(
			`/users/permowner/listens/${publicScrobbleId}`
		);

		// Hook: POST /users/permowner/listens/<id> bypasses Fedify and reaches SvelteKit resolve()
		let reachedResolve = false;
		const postRes = await guardedFedifyHandle({
			event: {
				request: makeFormRequest(
					{ score: '1' },
					`https://fediscrobble.app/users/permowner/listens/${publicScrobbleId}`
				),
				url: new URL(
					`https://fediscrobble.app/users/permowner/listens/${publicScrobbleId}?/toggleLove`
				),
				locals: {} as App.Locals,
				cookies: { get: () => undefined } as never
			} as unknown as Parameters<typeof guardedFedifyHandle>[0]['event'],
			resolve: () => {
				reachedResolve = true;
				return Promise.resolve(new Response('ok', { status: 200 }));
			}
		});
		expect(reachedResolve).toBe(true);
		expect(postRes.status).toBe(200);
	});

	it('returns 404 text/html for Accept: text/html on unknown /users/* and followers-only permalinks while keeping 406 for non-HTML non-AP clients', async () => {
		const html404Resolve = () =>
			Promise.resolve(
				new Response('<!doctype html><html><body>Not found</body></html>', {
					status: 404,
					headers: { 'Content-Type': 'text/html; charset=utf-8' }
				})
			);

		for (const path of [
			'/users/nobody-here',
			'/users/permowner/listens/does-not-exist',
			`/users/permowner/listens/${followersScrobbleId}`
		]) {
			const res = await guardedFedifyHandle({
				event: {
					request: new Request(`https://fediscrobble.app${path}`, {
						method: 'GET',
						headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' }
					}),
					url: new URL(`https://fediscrobble.app${path}`),
					locals: anonLocals,
					cookies: { get: () => undefined } as never
				} as unknown as Parameters<typeof guardedFedifyHandle>[0]['event'],
				resolve: html404Resolve
			});
			expect(res.status, `${path} status`).toBe(404);
			expect(res.headers.get('content-type'), `${path} content-type`).toContain('text/html');
			expect(res.headers.get('vary'), `${path} vary`).toContain('Accept');
			expect(await res.text()).toContain('Not found');
		}

		// Non-HTML, non-ActivityPub Accept headers still receive 406 Not acceptable on 404
		for (const rejectAccept of [
			'text/plain',
			'text/html;q=0, */*;q=0.8',
			'text/*;q=0, */*;q=0.8'
		]) {
			const nonHtmlRes = await guardedFedifyHandle({
				event: {
					request: new Request('https://fediscrobble.app/users/nobody-here', {
						method: 'GET',
						headers: { Accept: rejectAccept }
					}),
					url: new URL('https://fediscrobble.app/users/nobody-here'),
					locals: anonLocals,
					cookies: { get: () => undefined } as never
				} as unknown as Parameters<typeof guardedFedifyHandle>[0]['event'],
				resolve: html404Resolve
			});
			expect(nonHtmlRes.status, `Accept: ${rejectAccept}`).toBe(406);
			expect(nonHtmlRes.headers.get('content-type')).toContain('text/plain');
			expect(await nonHtmlRes.text()).toBe('Not acceptable');
		}

		// RFC 9110 Accept headers (*/*, text/*, */*;q=0.8, or missing Accept) also receive branded 404 text/html
		const htmlAcceptableHeaders: Array<{ label: string; headers: Record<string, string> }> = [
			{ label: 'Accept: */*', headers: { Accept: '*/*' } },
			{ label: 'Accept: text/*', headers: { Accept: 'text/*' } },
			{ label: 'Accept: */*;q=0.8', headers: { Accept: '*/*;q=0.8' } },
			{ label: 'missing Accept', headers: {} }
		];

		for (const path of [
			'/users/nobody-here',
			'/users/permowner/listens/does-not-exist',
			`/users/permowner/listens/${followersScrobbleId}`
		]) {
			for (const { label, headers } of htmlAcceptableHeaders) {
				const res = await guardedFedifyHandle({
					event: {
						request: new Request(`https://fediscrobble.app${path}`, {
							method: 'GET',
							headers
						}),
						url: new URL(`https://fediscrobble.app${path}`),
						locals: anonLocals,
						cookies: { get: () => undefined } as never
					} as unknown as Parameters<typeof guardedFedifyHandle>[0]['event'],
					resolve: html404Resolve
				});
				expect(res.status, `${path} (${label}) status`).toBe(404);
				expect(res.headers.get('content-type'), `${path} (${label}) content-type`).toContain(
					'text/html'
				);
				expect(res.headers.get('vary'), `${path} (${label}) vary`).toContain('Accept');
				expect(await res.text(), `${path} (${label}) body`).toContain('Not found');
			}
		}

		// ActivityPub clients still get AP JSON-LD for public listens and 404 for followers-only listens via guardedFedifyHandle
		const apPublicRes = await guardedFedifyHandle({
			event: {
				request: new Request(
					`https://fediscrobble.app/users/permowner/listens/${publicScrobbleId}`,
					{
						method: 'GET',
						headers: { Accept: 'application/activity+json' }
					}
				),
				url: new URL(`https://fediscrobble.app/users/permowner/listens/${publicScrobbleId}`),
				locals: anonLocals,
				cookies: { get: () => undefined } as never
			} as unknown as Parameters<typeof guardedFedifyHandle>[0]['event'],
			resolve: html404Resolve
		});
		expect(apPublicRes.status).toBe(200);
		expect(((await apPublicRes.json()) as { type: string }).type).toBe('Listen');

		const apFollowersRes = await guardedFedifyHandle({
			event: {
				request: new Request(
					`https://fediscrobble.app/users/permowner/listens/${followersScrobbleId}`,
					{
						method: 'GET',
						headers: { Accept: 'application/activity+json' }
					}
				),
				url: new URL(`https://fediscrobble.app/users/permowner/listens/${followersScrobbleId}`),
				locals: anonLocals,
				cookies: { get: () => undefined } as never
			} as unknown as Parameters<typeof guardedFedifyHandle>[0]['event'],
			resolve: html404Resolve
		});
		expect(apFollowersRes.status).toBe(404);
	});
});
