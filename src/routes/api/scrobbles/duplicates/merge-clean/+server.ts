import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { BULK_NO_STORE } from '#lib/server/scrobble-bulk-api';
import { mergeAndCleanDuplicates } from '#lib/server/duplicates';
import type { MergeCleanClusterInput } from '#lib/duplicates';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		return json({ error: 'Authentication required.' }, { status: 401, headers: BULK_NO_STORE });
	}

	const raw: unknown = await request.json().catch(() => null);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return json({ error: 'Invalid JSON request body.' }, { status: 400, headers: BULK_NO_STORE });
	}

	const body = raw as Record<string, unknown>;
	if (!Array.isArray(body.clusters)) {
		return json({ error: 'clusters must be an array.' }, { status: 400, headers: BULK_NO_STORE });
	}

	const clusters: MergeCleanClusterInput[] = [];
	for (const entry of body.clusters) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
			return json(
				{ error: 'Each cluster entry must be an object.' },
				{ status: 400, headers: BULK_NO_STORE }
			);
		}
		const obj = entry as Record<string, unknown>;
		if (typeof obj.keep_id !== 'string' || !Array.isArray(obj.delete_ids)) {
			return json(
				{ error: 'Each cluster must include keep_id (string) and delete_ids (string[]).' },
				{ status: 400, headers: BULK_NO_STORE }
			);
		}
		if (obj.delete_ids.some((id) => typeof id !== 'string')) {
			return json(
				{ error: 'delete_ids must be an array of strings.' },
				{ status: 400, headers: BULK_NO_STORE }
			);
		}
		clusters.push({
			keep_id: obj.keep_id,
			delete_ids: obj.delete_ids as string[]
		});
	}

	const mergeMetadata = typeof body.merge_metadata === 'boolean' ? body.merge_metadata : true;

	const result = mergeAndCleanDuplicates(locals.user.actor.id, {
		clusters,
		mergeMetadata
	});

	if (result.status === 'invalid') {
		return json({ error: result.error }, { status: 400, headers: BULK_NO_STORE });
	}

	return json(
		{
			deleted: result.deleted,
			merged: result.merged,
			merged_fields: result.mergedFields
		},
		{ headers: BULK_NO_STORE }
	);
};
