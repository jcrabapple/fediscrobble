import { error, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { actors, releases } from '#lib/server/db/schema';
import { broadcastActorUpdate, type FeaturedPin } from '#lib/server/federation';
import { assertPublicHttpUrl } from '#lib/server/url';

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
		const { type, title, artist, album, note, releaseId, coverUrl, source, subtitle } =
			body.featured;
		if (!['album', 'track', 'artist'].includes(type) || !title?.trim()) {
			error(400, 'featured item requires valid type and title');
		}

		const cleanTitle = title.trim().slice(0, 300);
		const cleanArtist = type === 'artist' ? undefined : artist?.trim().slice(0, 300) || undefined;
		const cleanAlbum = type === 'track' ? album?.trim().slice(0, 300) || undefined : undefined;
		const cleanNote = note?.trim().slice(0, 200) || undefined;
		const cleanSubtitle =
			!cleanArtist && !cleanNote ? subtitle?.trim().slice(0, 300) || undefined : undefined;
		const cleanSource: 'catalog' | 'custom' | undefined =
			source === 'catalog' || source === 'custom' ? source : undefined;
		const cleanReleaseId =
			cleanSource !== 'custom' && type === 'album' && typeof releaseId === 'string'
				? releaseId.trim().slice(0, 100) || undefined
				: undefined;

		let safeCoverUrl: string | undefined;
		if (typeof coverUrl === 'string' && coverUrl.trim()) {
			try {
				safeCoverUrl = assertPublicHttpUrl(coverUrl.trim(), 'cover URL').href;
			} catch {
				error(400, 'featured item coverUrl must be a valid public HTTP(S) URL');
			}
		}

		if (cleanReleaseId && !safeCoverUrl) {
			const [rel] = await db
				.select({ coverUrl: releases.coverUrl })
				.from(releases)
				.where(eq(releases.id, cleanReleaseId))
				.limit(1);
			if (rel?.coverUrl) {
				safeCoverUrl = rel.coverUrl;
			}
		}

		const payload: FeaturedPin = {
			type,
			title: cleanTitle,
			...(cleanArtist ? { artist: cleanArtist } : {}),
			...(cleanAlbum ? { album: cleanAlbum } : {}),
			...(cleanNote ? { note: cleanNote } : {}),
			...(cleanReleaseId ? { releaseId: cleanReleaseId } : {}),
			...(safeCoverUrl ? { coverUrl: safeCoverUrl } : {}),
			...(cleanSource ? { source: cleanSource } : {}),
			...(cleanSubtitle ? { subtitle: cleanSubtitle } : {})
		};
		serialized = JSON.stringify(payload);
	}

	await db
		.update(actors)
		.set({ featuredItemJson: serialized, updatedAt: new Date() })
		.where(eq(actors.id, locals.user.actor.id));

	void broadcastActorUpdate(locals.user.account.username);

	return json({ featured: serialized ? (JSON.parse(serialized) as FeaturedPin) : null });
};
