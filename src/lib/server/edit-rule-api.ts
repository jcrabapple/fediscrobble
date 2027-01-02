import { json } from '@sveltejs/kit';
import {
	EditRuleError,
	applyEditRulesRetroactively,
	createActorEditRule,
	deleteActorEditRule,
	listActorEditRules,
	testEditRulePayload,
	updateActorEditRule
} from './edit-rules';

export const EDIT_RULE_NO_STORE = { 'Cache-Control': 'private, no-store' };

function err(message: string, status: number): Response {
	return json({ error: message }, { status, headers: EDIT_RULE_NO_STORE });
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
	const raw: unknown = await request.json().catch(() => null);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	return raw as Record<string, unknown>;
}

export function handleListEditRules(actorId: string): Response {
	const rules = listActorEditRules(actorId);
	return json({ rules, total: rules.length }, { headers: EDIT_RULE_NO_STORE });
}

export async function handleCreateEditRule(actorId: string, request: Request): Promise<Response> {
	const body = await readJsonObject(request);
	if (!body) return err('Invalid JSON request body.', 400);
	try {
		const rule = createActorEditRule(actorId, body);
		return json({ rule }, { status: 201, headers: EDIT_RULE_NO_STORE });
	} catch (e) {
		if (e instanceof EditRuleError) return err(e.message, e.status);
		throw e;
	}
}

export async function handleUpdateEditRule(
	actorId: string,
	ruleId: string,
	request: Request
): Promise<Response> {
	const id = ruleId?.trim();
	if (!id) return err('Missing rule ID.', 400);
	const body = await readJsonObject(request);
	if (!body) return err('Invalid JSON request body.', 400);
	try {
		const rule = updateActorEditRule(actorId, id, body);
		return json({ rule }, { headers: EDIT_RULE_NO_STORE });
	} catch (e) {
		if (e instanceof EditRuleError) return err(e.message, e.status);
		throw e;
	}
}

export function handleDeleteEditRule(actorId: string, ruleId: string): Response {
	const id = ruleId?.trim();
	if (!id) return err('Missing rule ID.', 400);
	try {
		deleteActorEditRule(actorId, id);
		return json({ deleted: true }, { headers: EDIT_RULE_NO_STORE });
	} catch (e) {
		if (e instanceof EditRuleError) return err(e.message, e.status);
		throw e;
	}
}

export async function handleTestEditRule(actorId: string, request: Request): Promise<Response> {
	const body = await readJsonObject(request);
	if (!body) return err('Invalid JSON request body.', 400);

	const sampleRaw = body.sample;
	if (!sampleRaw || typeof sampleRaw !== 'object' || Array.isArray(sampleRaw)) {
		return err('sample { artist, track, album } is required.', 400);
	}
	const sample = sampleRaw as Record<string, unknown>;
	const ruleRaw = body.rule;
	if (
		ruleRaw !== undefined &&
		(typeof ruleRaw !== 'object' || ruleRaw === null || Array.isArray(ruleRaw))
	) {
		return err('rule must be an object when provided.', 400);
	}

	try {
		const result = await testEditRulePayload({
			actorId,
			rule: ruleRaw ?? undefined,
			useSavedRules: Boolean(body.use_saved_rules),
			sample: {
				artist: typeof sample.artist === 'string' ? sample.artist : '',
				track: typeof sample.track === 'string' ? sample.track : '',
				album: typeof sample.album === 'string' ? sample.album : '',
				album_artist: typeof sample.album_artist === 'string' ? sample.album_artist : ''
			}
		});
		return json(result, { headers: EDIT_RULE_NO_STORE });
	} catch (e) {
		if (e instanceof EditRuleError) return err(e.message, e.status);
		throw e;
	}
}

export async function handleApplyEditRules(actorId: string, request: Request): Promise<Response> {
	const body = await readJsonObject(request);
	if (!body) return err('Invalid JSON request body.', 400);

	const ruleId =
		typeof body.rule_id === 'string' && body.rule_id.trim() ? body.rule_id.trim() : null;
	const dryRun = body.dry_run !== false;
	const rawLimit = typeof body.limit === 'number' ? body.limit : 2000;
	const cursor = typeof body.cursor === 'string' && body.cursor.trim() ? body.cursor.trim() : null;

	try {
		const result = await applyEditRulesRetroactively({
			actorId,
			ruleId,
			dryRun,
			limit: Number.isFinite(rawLimit) ? rawLimit : 2000,
			cursor
		});
		return json(result, { headers: EDIT_RULE_NO_STORE });
	} catch (e) {
		if (e instanceof EditRuleError) return err(e.message, e.status);
		throw e;
	}
}
