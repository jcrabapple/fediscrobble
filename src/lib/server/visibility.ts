import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { localAccounts } from './db/schema';
import { broadcastActorUpdate } from './federation';
import type { ScrobbleVisibility } from './scrobble';

const ALLOWED_VISIBILITIES: readonly ScrobbleVisibility[] = ['public', 'unlisted', 'followers'];

export function parseVisibility(raw: string | null | undefined): ScrobbleVisibility | null {
	if (raw === 'public' || raw === 'unlisted' || raw === 'followers') {
		return raw;
	}
	return null;
}

export function parseVisibilityOrDefault(
	raw: string | null | undefined,
	fallback: ScrobbleVisibility = 'public'
): ScrobbleVisibility {
	return parseVisibility(raw) ?? fallback;
}

export interface UpdateAccountVisibilityParams {
	actorId: string;
	username?: string;
	visibility?: string;
	requireFollowApproval?: unknown;
	currentRequireFollowApproval: boolean;
	broadcastUpdate?: boolean;
}

export async function updateAccountVisibility(params: UpdateAccountVisibilityParams): Promise<{
	defaultVisibility: ScrobbleVisibility;
	requireFollowApproval: boolean;
}> {
	const visibility = params.visibility as ScrobbleVisibility | undefined;
	if (!visibility || !ALLOWED_VISIBILITIES.includes(visibility)) {
		error(400, 'visibility must be public, unlisted, or followers');
	}

	// Switching to followers-only automatically enables follow approval so private circles stay private
	const requireFollowApproval =
		visibility === 'followers'
			? true
			: typeof params.requireFollowApproval === 'boolean'
				? params.requireFollowApproval
				: params.currentRequireFollowApproval;

	await db
		.update(localAccounts)
		.set({
			defaultVisibility: visibility,
			requireFollowApproval
		})
		.where(eq(localAccounts.actorId, params.actorId));

	if (params.broadcastUpdate && params.username) {
		void broadcastActorUpdate(params.username);
	}

	return {
		defaultVisibility: visibility,
		requireFollowApproval
	};
}
