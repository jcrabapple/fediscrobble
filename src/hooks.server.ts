import { sequence } from '@sveltejs/kit/hooks';
import { fedifyHook } from '@fedify/sveltekit';
import { federation } from '#lib/server/federation';
import { getSessionUser } from '#lib/server/auth';

type HookHandle = Parameters<typeof sequence>[number];

const sessionHandle: HookHandle = async ({ event, resolve }) => {
	event.locals.user = await getSessionUser(event.cookies);
	return resolve(event);
};

export const handle = sequence(fedifyHook(federation), sessionHandle);
