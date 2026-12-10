import { error, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { actors } from '#lib/server/db/schema';
import { broadcastActorUpdate, type FeaturedPin } from '#lib/server/federation';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		featured?: FeaturedPin | null;
	} | null;

	if (!body || !('featured' in body)) {
		error(400, 'featured payload is required');
	}

	let serialized: string | null = null;
	if (body.featured) {
		const { type, title, subtitle } = body.featured;
		if (!['album', 'track', 'artist'].includes(type) || !title?.trim()) {
			error(400, 'featured item requires valid type and title');
		}
		serialized = JSON.stringify({
			type,
			title: title.trim(),
			subtitle: subtitle?.trim() || undefined
		});
	}

	await db
		.update(actors)
		.set({ featuredItemJson: serialized, updatedAt: new Date() })
		.where(eq(actors.id, locals.user.actor.id));

	void broadcastActorUpdate(locals.user.account.username);

	return json({ featured: serialized ? (JSON.parse(serialized) as FeaturedPin) : null });
};
