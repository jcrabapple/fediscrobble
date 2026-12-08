import { sequence } from '@sveltejs/kit/hooks';
import { fedifyHook } from '@fedify/sveltekit';
import { federation } from '#lib/server/federation';
import '#lib/server/atproto';
import { getSessionUser } from '#lib/server/auth';
import { startWeeklyDigestScheduler } from '#lib/server/scheduler';

startWeeklyDigestScheduler();

type HookHandle = Parameters<typeof sequence>[number];

const sessionHandle: HookHandle = async ({ event, resolve }) => {
	event.locals.user = await getSessionUser(event.cookies);
	return resolve(event);
};

export const handle = sequence(fedifyHook(federation), sessionHandle);
