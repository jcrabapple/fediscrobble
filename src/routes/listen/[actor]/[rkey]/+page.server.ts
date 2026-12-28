import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { resolveListenByActorAndRkey } from '#lib/server/entities';
import { getPublicOrigin } from '#lib/server/federation';

export async function _loadListenResolverPage(args: {
	actor: string;
	rkey: string;
	url: URL;
	locals: App.Locals;
}) {
	const publicOrigin = getPublicOrigin(args.url.origin);
	const resolved = await resolveListenByActorAndRkey(args.actor, args.rkey, {
		viewerActorId: args.locals.user?.actor.id ?? null,
		origin: publicOrigin
	});

	if (!resolved) {
		error(404, 'Listen not found');
	}

	if (resolved.localUsername) {
		redirect(
			302,
			`/users/${encodeURIComponent(resolved.localUsername)}/listens/${encodeURIComponent(resolved.listen.id)}`
		);
	}

	return {
		listen: resolved.listen,
		publicOrigin
	};
}

export const load: PageServerLoad = ({ params, url, locals }) =>
	_loadListenResolverPage({
		actor: params.actor,
		rkey: params.rkey,
		url,
		locals
	});
