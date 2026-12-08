import { timingSafeEqual } from 'node:crypto';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isInstanceAdmin } from '#lib/server/auth';
import { runWeeklyDigestPass } from '#lib/server/scheduler';

function hasValidCronSecret(request: Request): boolean {
	const configured = process.env.CRON_SECRET?.trim();
	if (!configured) return false;
	const auth = request.headers.get('authorization') || '';
	const match = auth.match(/^Bearer\s+(.+)$/i);
	const provided = match?.[1]?.trim();
	if (!provided) return false;
	const a = Buffer.from(configured);
	const b = Buffer.from(provided);
	return a.length === b.length && timingSafeEqual(a, b);
}

export const POST: RequestHandler = async ({ locals, request, url }) => {
	const viaSecret = hasValidCronSecret(request);
	let viaAdmin = false;
	if (!viaSecret && locals.user) {
		viaAdmin = await isInstanceAdmin(
			locals.user.actor.id,
			locals.user.account.username,
			locals.user.actor.handle
		);
	}

	if (!viaSecret && !viaAdmin) {
		error(401, 'Valid CRON_SECRET bearer token or admin session required');
	}

	const force = url.searchParams.get('force') === '1';
	const summary = await runWeeklyDigestPass({ force });
	return json({ status: 'ok', ...summary });
};
