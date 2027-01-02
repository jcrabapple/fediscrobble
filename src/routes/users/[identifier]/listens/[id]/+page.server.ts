import { error, redirect } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { db } from '#lib/server/db';
import { localAccounts } from '#lib/server/db/schema';
import { getSingleListenDetail } from '#lib/server/entities';
import { getPublicOrigin } from '#lib/server/federation';
import {
	deleteOwnedScrobble,
	editOwnedScrobble,
	toggleOwnedScrobbleLove
} from '#lib/server/profile-actions';
import { getActiveObsessionForViewer } from '#lib/server/reports';
import { parseVisibilityOrDefault } from '#lib/server/visibility';

export async function _loadListenPermalinkPage(args: {
	identifier: string;
	id: string;
	url: URL;
	locals: App.Locals;
}) {
	const lowerIdentifier = args.identifier.trim().toLowerCase();
	const [account] = await db
		.select({
			actorId: localAccounts.actorId,
			username: localAccounts.username,
			instanceDomain: localAccounts.instanceDomain
		})
		.from(localAccounts)
		.where(sql`lower(${localAccounts.username}) = ${lowerIdentifier}`)
		.limit(1);

	if (!account) {
		error(404, 'Listen not found');
	}

	const publicOrigin = getPublicOrigin(args.url.origin);
	const listen = await getSingleListenDetail(args.id, {
		viewerActorId: args.locals.user?.actor.id ?? null,
		origin: publicOrigin,
		expectedActorId: account.actorId
	});

	if (!listen) {
		error(404, 'Listen not found');
	}

	const isOwner = args.locals.user?.actor.id === account.actorId;
	const viewerObsession =
		isOwner && args.locals.user
			? getActiveObsessionForViewer(args.locals.user.actor.id, true)
			: null;
	return {
		listen,
		isOwner,
		instanceDomain: isOwner ? account.instanceDomain : null,
		viewerObsession,
		defaultVisibility: parseVisibilityOrDefault(args.locals.user?.account.defaultVisibility),
		publicOrigin
	};
}

export async function _editListenAction(args: {
	identifier: string;
	id: string;
	request: Request;
	locals: App.Locals;
}) {
	return editOwnedScrobble({
		identifier: args.identifier,
		scrobbleId: args.id,
		request: args.request,
		locals: args.locals,
		entityLabel: 'Listen'
	});
}

export async function _deleteListenAction(args: {
	identifier: string;
	id: string;
	locals: App.Locals;
	useShortPrefix?: boolean;
}) {
	const result = await deleteOwnedScrobble({
		identifier: args.identifier,
		scrobbleId: args.id,
		locals: args.locals,
		entityLabel: 'Listen'
	});
	if (!result.ok) {
		return result.failure;
	}

	const prefix = args.useShortPrefix ? '/@' : '/users/';
	redirect(303, `${prefix}${encodeURIComponent(result.username)}`);
}

export async function _toggleListenLoveAction(args: {
	identifier: string;
	id: string;
	request: Request;
	locals: App.Locals;
}) {
	return toggleOwnedScrobbleLove({
		identifier: args.identifier,
		scrobbleId: args.id,
		request: args.request,
		locals: args.locals,
		entityLabel: 'Listen'
	});
}

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadListenPermalinkPage({
		identifier: params.identifier,
		id: params.id,
		url,
		locals
	});

export const actions: Actions = {
	editScrobble: ({ params, request, locals }) =>
		_editListenAction({ identifier: params.identifier, id: params.id, request, locals }),
	deleteScrobble: ({ params, url, locals }) =>
		_deleteListenAction({
			identifier: params.identifier,
			id: params.id,
			locals,
			useShortPrefix: url.pathname.startsWith('/@')
		}),
	toggleLove: ({ params, request, locals }) =>
		_toggleListenLoveAction({ identifier: params.identifier, id: params.id, request, locals })
};
