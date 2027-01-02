import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { albumHref, artistHref, trackHref } from '#lib/entity-urls';
import { db } from './db';
import { releases, rotationItems, scrobbles } from './db/schema';
import type { FeaturedPin } from './federation';
import { normalizeAlbumKey, normalizeKeyPart, normalizeTrackKey } from './metadata';
import type { ScrobbleVisibility } from './scrobble';

const VISIBLE_CATALOG_SCOPES: ScrobbleVisibility[] = ['public', 'unlisted'];

export interface ResolvedFeaturedPin extends FeaturedPin {
	resolvedArtist: string | null;
	resolvedNote: string | null;
	resolvedCoverUrl: string | null;
	entityHref: string | null;
	artistHref: string | null;
	isLinkable: boolean;
}

export interface ResolvedRotationItem {
	id: string;
	actorId: string;
	releaseId: string | null;
	entitySource: string | null;
	artistName: string;
	albumName: string;
	coverUrl: string | null;
	note: string;
	position: number;
	createdAt: Date;
	albumHref: string | null;
	artistHref: string | null;
	isLinkable: boolean;
}

export function parseFeaturedPin(rawJson: string | null | undefined): FeaturedPin | null {
	if (!rawJson) return null;
	try {
		const parsed = JSON.parse(rawJson) as Partial<FeaturedPin> | null;
		if (
			!parsed ||
			(parsed.type !== 'album' && parsed.type !== 'track' && parsed.type !== 'artist') ||
			typeof parsed.title !== 'string' ||
			!parsed.title.trim()
		) {
			return null;
		}
		return {
			type: parsed.type,
			title: parsed.title.trim(),
			...(typeof parsed.artist === 'string' && parsed.artist.trim()
				? { artist: parsed.artist.trim() }
				: {}),
			...(typeof parsed.album === 'string' && parsed.album.trim()
				? { album: parsed.album.trim() }
				: {}),
			...(typeof parsed.note === 'string' && parsed.note.trim()
				? { note: parsed.note.trim() }
				: {}),
			...(typeof parsed.releaseId === 'string' && parsed.releaseId.trim()
				? { releaseId: parsed.releaseId.trim() }
				: {}),
			...(typeof parsed.coverUrl === 'string' && parsed.coverUrl.trim()
				? { coverUrl: parsed.coverUrl.trim() }
				: {}),
			...(parsed.source === 'catalog' || parsed.source === 'custom'
				? { source: parsed.source }
				: {}),
			...(typeof parsed.subtitle === 'string' && parsed.subtitle.trim()
				? { subtitle: parsed.subtitle.trim() }
				: {}),
			...(typeof parsed.url === 'string' && parsed.url.trim() ? { url: parsed.url.trim() } : {})
		};
	} catch {
		return null;
	}
}

async function resolveVisibleArtist(artistName: string): Promise<{
	canonicalArtist: string;
	coverUrl: string | null;
} | null> {
	const trimmed = artistName.trim();
	if (!trimmed) return null;

	const normArtistKey = normalizeKeyPart(trimmed);
	const artistMatch = normArtistKey
		? eq(scrobbles.normalizedArtistKey, normArtistKey)
		: sql`lower(${scrobbles.artistName}) = ${trimmed.toLowerCase()}`;

	const [canonicalRow] = await db
		.select({
			artistName: scrobbles.artistName,
			coverUrl: sql<string | null>`max(${releases.coverUrl})`.as('cover_url')
		})
		.from(scrobbles)
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(and(artistMatch, inArray(scrobbles.visibility, VISIBLE_CATALOG_SCOPES)))
		.groupBy(scrobbles.artistName)
		.orderBy(desc(sql`count(*)`))
		.limit(1);

	if (!canonicalRow) return null;
	return {
		canonicalArtist: canonicalRow.artistName,
		coverUrl: canonicalRow.coverUrl ?? null
	};
}

async function resolveVisibleAlbum(
	artistName: string,
	albumName: string,
	releaseId?: string | null
): Promise<{
	canonicalArtist: string;
	canonicalAlbum: string;
	coverUrl: string | null;
} | null> {
	const cleanArtist = artistName.trim();
	const cleanAlbum = albumName.trim();
	if (!cleanArtist || !cleanAlbum) return null;

	let releaseRow: typeof releases.$inferSelect | undefined;
	if (releaseId) {
		const [byId] = await db.select().from(releases).where(eq(releases.id, releaseId)).limit(1);
		releaseRow = byId;
	}

	if (!releaseRow) {
		const normAlbumKey = normalizeAlbumKey(cleanArtist, cleanAlbum);
		const [byKey] = await db
			.select()
			.from(releases)
			.where(eq(releases.normalizedKey, normAlbumKey))
			.limit(1);
		releaseRow = byKey;
	}

	const normArtistKey = normalizeKeyPart(cleanArtist);
	const albumMatch = releaseRow
		? eq(scrobbles.releaseId, releaseRow.id)
		: and(
				normArtistKey
					? eq(scrobbles.normalizedArtistKey, normArtistKey)
					: sql`lower(${scrobbles.artistName}) = ${cleanArtist.toLowerCase()}`,
				sql`lower(${scrobbles.albumName}) = ${cleanAlbum.toLowerCase()}`
			);

	const [visiblePlay] = await db
		.select({
			artistName: scrobbles.artistName,
			albumName: scrobbles.albumName
		})
		.from(scrobbles)
		.where(and(albumMatch, inArray(scrobbles.visibility, VISIBLE_CATALOG_SCOPES)))
		.orderBy(desc(scrobbles.listenedAt))
		.limit(1);

	if (!visiblePlay) return null;

	return {
		canonicalArtist: releaseRow?.artistName || visiblePlay.artistName,
		canonicalAlbum: releaseRow?.albumName || visiblePlay.albumName,
		coverUrl: releaseRow?.coverUrl ?? null
	};
}

async function resolveVisibleTrack(
	artistName: string,
	trackName: string
): Promise<{
	canonicalArtist: string;
	canonicalTrack: string;
	coverUrl: string | null;
} | null> {
	const cleanArtist = artistName.trim();
	const cleanTrack = trackName.trim();
	if (!cleanArtist || !cleanTrack) return null;

	const normTrackKey = normalizeTrackKey(cleanArtist, cleanTrack);
	const [visiblePlay] = await db
		.select({
			artistName: scrobbles.artistName,
			trackName: scrobbles.trackName,
			coverUrl: releases.coverUrl
		})
		.from(scrobbles)
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(
			and(
				eq(scrobbles.normalizedTrackKey, normTrackKey),
				inArray(scrobbles.visibility, VISIBLE_CATALOG_SCOPES)
			)
		)
		.orderBy(desc(scrobbles.listenedAt))
		.limit(1);

	if (!visiblePlay) return null;

	return {
		canonicalArtist: visiblePlay.artistName,
		canonicalTrack: visiblePlay.trackName,
		coverUrl: visiblePlay.coverUrl ?? null
	};
}

export async function resolveFeaturedPinView(
	pin: FeaturedPin | null
): Promise<ResolvedFeaturedPin | null> {
	if (!pin) return null;

	if (pin.source === 'custom') {
		return {
			...pin,
			resolvedArtist: pin.type === 'artist' ? pin.title : (pin.artist ?? null),
			resolvedNote: pin.note ?? null,
			resolvedCoverUrl: pin.coverUrl ?? null,
			entityHref: null,
			artistHref: null,
			isLinkable: false
		};
	}

	if (pin.type === 'artist') {
		const visible = await resolveVisibleArtist(pin.title);
		const note = pin.note ?? pin.subtitle ?? null;
		return {
			...pin,
			resolvedArtist: visible?.canonicalArtist ?? pin.title,
			resolvedNote: note,
			resolvedCoverUrl: pin.coverUrl ?? visible?.coverUrl ?? null,
			entityHref: visible ? artistHref(visible.canonicalArtist) : null,
			artistHref: null,
			isLinkable: Boolean(visible)
		};
	}

	if (pin.type === 'album') {
		const explicitArtist = pin.artist ?? null;
		const candidateArtist = explicitArtist ?? pin.subtitle ?? null;
		const visibleAlbum = candidateArtist
			? await resolveVisibleAlbum(candidateArtist, pin.title, pin.releaseId)
			: null;

		if (visibleAlbum) {
			return {
				...pin,
				resolvedArtist: visibleAlbum.canonicalArtist,
				resolvedNote: pin.note ?? null,
				resolvedCoverUrl: pin.coverUrl ?? visibleAlbum.coverUrl ?? null,
				entityHref: albumHref(visibleAlbum.canonicalArtist, visibleAlbum.canonicalAlbum),
				artistHref: artistHref(visibleAlbum.canonicalArtist),
				isLinkable: true
			};
		}

		// Album itself is not publicly visible (e.g. private-only scrobble or legacy free-text)
		const visibleArtist = explicitArtist ? await resolveVisibleArtist(explicitArtist) : null;
		return {
			...pin,
			resolvedArtist: explicitArtist,
			resolvedNote: pin.note ?? (explicitArtist ? null : (pin.subtitle ?? null)),
			resolvedCoverUrl: pin.coverUrl ?? null,
			entityHref: null,
			artistHref: visibleArtist ? artistHref(visibleArtist.canonicalArtist) : null,
			isLinkable: false
		};
	}

	// type === 'track'
	const explicitArtist = pin.artist ?? null;
	const candidateArtist = explicitArtist ?? pin.subtitle ?? null;
	const visibleTrack = candidateArtist
		? await resolveVisibleTrack(candidateArtist, pin.title)
		: null;

	if (visibleTrack) {
		return {
			...pin,
			resolvedArtist: visibleTrack.canonicalArtist,
			resolvedNote: pin.note ?? null,
			resolvedCoverUrl: pin.coverUrl ?? visibleTrack.coverUrl ?? null,
			entityHref: trackHref(visibleTrack.canonicalArtist, visibleTrack.canonicalTrack),
			artistHref: artistHref(visibleTrack.canonicalArtist),
			isLinkable: true
		};
	}

	const visibleArtist = explicitArtist ? await resolveVisibleArtist(explicitArtist) : null;
	return {
		...pin,
		resolvedArtist: explicitArtist,
		resolvedNote: pin.note ?? (explicitArtist ? null : (pin.subtitle ?? null)),
		resolvedCoverUrl: pin.coverUrl ?? null,
		entityHref: null,
		artistHref: visibleArtist ? artistHref(visibleArtist.canonicalArtist) : null,
		isLinkable: false
	};
}

export async function resolveRotationCrateViews(
	items: Array<typeof rotationItems.$inferSelect>
): Promise<ResolvedRotationItem[]> {
	return Promise.all(
		items.map(async (item): Promise<ResolvedRotationItem> => {
			if (item.entitySource === 'custom') {
				return {
					...item,
					albumHref: null,
					artistHref: null,
					isLinkable: false
				};
			}

			const [visibleAlbum, visibleArtist] = await Promise.all([
				resolveVisibleAlbum(item.artistName, item.albumName, item.releaseId),
				resolveVisibleArtist(item.artistName)
			]);

			const resolvedAlbumHref = visibleAlbum
				? albumHref(visibleAlbum.canonicalArtist, visibleAlbum.canonicalAlbum)
				: null;
			const resolvedArtistHref = visibleArtist ? artistHref(visibleArtist.canonicalArtist) : null;

			return {
				...item,
				coverUrl: item.coverUrl ?? visibleAlbum?.coverUrl ?? null,
				albumHref: resolvedAlbumHref,
				artistHref: resolvedArtistHref,
				isLinkable: Boolean(resolvedAlbumHref || resolvedArtistHref)
			};
		})
	);
}
