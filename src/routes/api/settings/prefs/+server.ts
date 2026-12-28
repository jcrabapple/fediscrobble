import { json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { localAccounts } from '#lib/server/db/schema';
import { invalidateNeighborCache } from '#lib/server/reports';
import { parseAccountPrefs, updateAccountPrefs } from '#lib/server/scheduler';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: NO_STORE });
	}
	const [account] = await db
		.select({ prefsJson: localAccounts.prefsJson })
		.from(localAccounts)
		.where(eq(localAccounts.actorId, locals.user.actor.id))
		.limit(1);
	const prefs = parseAccountPrefs(account?.prefsJson);
	return json(
		{
			hide_from_neighbors: prefs.hideFromNeighbors,
			apply_edit_rules_on_import: prefs.applyEditRulesOnImport
		},
		{ headers: NO_STORE }
	);
};

export const PATCH: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: NO_STORE });
	}
	const raw: unknown = await request.json().catch(() => null);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return json({ error: 'Invalid JSON request body.' }, { status: 400, headers: NO_STORE });
	}
	const body = raw as Record<string, unknown>;
	const patch: { hideFromNeighbors?: boolean; applyEditRulesOnImport?: boolean } = {};
	if (body.hide_from_neighbors !== undefined) {
		if (typeof body.hide_from_neighbors !== 'boolean') {
			return json(
				{ error: 'hide_from_neighbors must be a boolean.' },
				{ status: 400, headers: NO_STORE }
			);
		}
		patch.hideFromNeighbors = body.hide_from_neighbors;
	}
	if (body.apply_edit_rules_on_import !== undefined) {
		if (typeof body.apply_edit_rules_on_import !== 'boolean') {
			return json(
				{ error: 'apply_edit_rules_on_import must be a boolean.' },
				{ status: 400, headers: NO_STORE }
			);
		}
		patch.applyEditRulesOnImport = body.apply_edit_rules_on_import;
	}
	if (Object.keys(patch).length === 0) {
		return json(
			{ error: 'No recognized preference fields provided.' },
			{ status: 400, headers: NO_STORE }
		);
	}

	const updated = updateAccountPrefs(locals.user.actor.id, patch);
	if (patch.hideFromNeighbors !== undefined) {
		invalidateNeighborCache();
	}
	return json(
		{
			hide_from_neighbors: updated.hideFromNeighbors,
			apply_edit_rules_on_import: updated.applyEditRulesOnImport
		},
		{ headers: NO_STORE }
	);
};
