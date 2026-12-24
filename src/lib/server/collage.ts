import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import satori from 'satori';
import { renderAsync } from '@resvg/resvg-js';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { actors, releases, scrobbles } from './db/schema';
import type { ScrobbleVisibility, StatsPeriod } from './scrobble';
import { safePublicFetch } from './url';

const require = createRequire(import.meta.url);

export type CollageGridSize = 3 | 4 | 5;

export interface CollageAlbum {
	releaseId: string;
	artistName: string;
	albumName: string;
	coverUrl: string | null;
	playCount: number;
}

export interface CollageResult {
	png: Buffer;
	altText: string;
	albums: CollageAlbum[];
	size: CollageGridSize;
	period: StatsPeriod;
}

type SatoriFont = { name: string; data: Buffer; weight: 400 | 700; style: 'normal' };

let cachedFontsPromise: Promise<SatoriFont[]> | null = null;

function loadSatoriFonts(): Promise<SatoriFont[]> {
	if (cachedFontsPromise) return cachedFontsPromise;
	const promise = (async () => {
		const subsets = ['latin', 'latin-ext', 'cyrillic', 'greek'] as const;
		const specs: Array<{ fontPath: string; weight: 400 | 700 }> = [];
		for (const subset of subsets) {
			for (const weight of [400, 700] as const) {
				specs.push({
					fontPath: require.resolve(
						`@fontsource/inter/files/inter-${subset}-${weight}-normal.woff`
					),
					weight
				});
			}
		}
		return Promise.all(
			specs.map(async ({ fontPath, weight }) => ({
				name: 'Inter',
				data: await readFile(fontPath),
				weight,
				style: 'normal' as const
			}))
		);
	})().catch((err) => {
		if (cachedFontsPromise === promise) {
			cachedFontsPromise = null;
		}
		throw err;
	});
	cachedFontsPromise = promise;
	return promise;
}

const TILE_PALETTE = [
	['#134e4a', '#0f172a'],
	['#1e3a5f', '#0f172a'],
	['#3b1d5e', '#111827'],
	['#4c1d3d', '#111827'],
	['#1f3a3d', '#09090b'],
	['#292524', '#0c0a09']
];

const MAX_COVER_BYTES = 5 * 1024 * 1024;

function detectSatoriSupportedMime(buf: Buffer): string | null {
	if (buf.length < 12) return null;
	// PNG: 89 50 4E 47 0D 0A 1A 0A
	if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
		return 'image/png';
	}
	// JPEG: FF D8 FF
	if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
		return 'image/jpeg';
	}
	// GIF: GIF87a / GIF89a (WebP is intentionally excluded because @resvg/resvg-js cannot decode WebP)
	if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
		return 'image/gif';
	}
	return null;
}

async function fetchCoverAsDataUri(rawUrl: string): Promise<string | null> {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') {
		return null;
	}
	try {
		const res = await safePublicFetch(rawUrl, {
			headers: { 'User-Agent': 'FediScrobble/0.4.0 (https://fediscrobble.app)' },
			signal: AbortSignal.timeout(5000)
		});
		if (!res.ok) return null;

		const declaredLen = Number(res.headers.get('content-length') || '0');
		if (declaredLen > MAX_COVER_BYTES) {
			await res.body?.cancel().catch(() => {});
			return null;
		}

		if (!res.body) return null;
		const reader = res.body.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value) {
				total += value.byteLength;
				if (total > MAX_COVER_BYTES) {
					await reader.cancel().catch(() => {});
					return null;
				}
				chunks.push(value);
			}
		}

		if (total === 0) return null;
		const buf = Buffer.concat(chunks);
		const mime = detectSatoriSupportedMime(buf);
		if (!mime) return null;

		return `data:${mime};base64,${buf.toString('base64')}`;
	} catch {
		return null;
	}
}

export function buildCollageAltText(
	handle: string,
	albums: CollageAlbum[],
	size: CollageGridSize,
	period: StatsPeriod
): string {
	const periodLabel =
		period === '7d' ? 'past 7 days' : period === '30d' ? 'past 30 days' : 'all time';
	if (albums.length === 0) {
		return `${size}x${size} album collage (${periodLabel}) for ${handle}: no album plays recorded yet.`;
	}
	const list = albums
		.map(
			(a, idx) =>
				`${idx + 1}. ${a.artistName} - ${a.albumName} (${a.playCount} ${a.playCount === 1 ? 'play' : 'plays'})`
		)
		.join(', ');
	return `Top ${albums.length} albums (${periodLabel}, ${size}x${size} collage) for ${handle}: ${list}`;
}

export async function getTopAlbumsForCollage(
	actorId: string,
	size: CollageGridSize = 3,
	period: StatsPeriod = '7d',
	includeFollowersOnly = false,
	publicOnly = false
): Promise<CollageAlbum[]> {
	const allowedVisibilities: ScrobbleVisibility[] = publicOnly
		? ['public']
		: includeFollowersOnly
			? ['public', 'unlisted', 'followers']
			: ['public', 'unlisted'];

	const since =
		period === '7d'
			? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
			: period === '30d'
				? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
				: null;

	const baseClause = and(
		eq(scrobbles.actorId, actorId),
		inArray(scrobbles.visibility, allowedVisibilities)
	);
	const whereClause = since ? and(baseClause, gte(scrobbles.listenedAt, since)) : baseClause;

	const rows = await db
		.select({
			releaseId: releases.id,
			artistName: releases.artistName,
			albumName: releases.albumName,
			coverUrl: releases.coverUrl,
			playCount: sql<number>`count(*)`.as('play_count')
		})
		.from(scrobbles)
		.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(whereClause)
		.groupBy(releases.id)
		.orderBy(desc(sql`count(*)`))
		.limit(size * size);

	return rows.map((r) => ({
		releaseId: r.releaseId,
		artistName: r.artistName,
		albumName: r.albumName,
		coverUrl: r.coverUrl,
		playCount: Number(r.playCount)
	}));
}

function truncateText(text: string, maxLen: number): string {
	return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

const COLLAGE_CACHE_TTL_MS = 5 * 60 * 1000;
const COLLAGE_CACHE_MAX_ENTRIES = 64;
const MAX_CONCURRENT_COLLAGE_RENDERS = 2;

const collageCache = new Map<string, { result: CollageResult; expiresAt: number }>();
const inFlightCollages = new Map<string, Promise<CollageResult>>();
let activeCollageRenders = 0;
const renderWaitQueue: Array<() => void> = [];

async function acquireCollageRenderSlot(): Promise<void> {
	if (activeCollageRenders < MAX_CONCURRENT_COLLAGE_RENDERS) {
		activeCollageRenders += 1;
		return;
	}
	await new Promise<void>((resolve) => {
		renderWaitQueue.push(() => {
			activeCollageRenders += 1;
			resolve();
		});
	});
}

function releaseCollageRenderSlot(): void {
	activeCollageRenders = Math.max(0, activeCollageRenders - 1);
	const next = renderWaitQueue.shift();
	if (next) next();
}

function getCachedCollage(key: string): CollageResult | null {
	const entry = collageCache.get(key);
	if (!entry) return null;
	if (entry.expiresAt <= Date.now()) {
		collageCache.delete(key);
		return null;
	}
	// Refresh LRU position
	collageCache.delete(key);
	collageCache.set(key, entry);
	return entry.result;
}

function setCachedCollage(key: string, result: CollageResult): void {
	if (collageCache.size >= COLLAGE_CACHE_MAX_ENTRIES) {
		const oldestKey = collageCache.keys().next().value;
		if (oldestKey) collageCache.delete(oldestKey);
	}
	collageCache.set(key, { result, expiresAt: Date.now() + COLLAGE_CACHE_TTL_MS });
}

export function clearCollageCache(): void {
	collageCache.clear();
}

export async function generateAlbumCollage(options: {
	actorId: string;
	size?: CollageGridSize;
	period?: StatsPeriod;
	showLabels?: boolean;
	includeFollowersOnly?: boolean;
	publicOnly?: boolean;
}): Promise<CollageResult> {
	const size: CollageGridSize = options.size === 4 || options.size === 5 ? options.size : 3;
	const period: StatsPeriod =
		options.period === '30d' || options.period === 'all' ? options.period : '7d';
	const showLabels = options.showLabels ?? true;
	const publicOnly = Boolean(options.publicOnly);
	const includeFollowersOnly = !publicOnly && Boolean(options.includeFollowersOnly);

	const [actorRow] = await db
		.select({ handle: actors.handle, displayName: actors.displayName })
		.from(actors)
		.where(eq(actors.id, options.actorId))
		.limit(1);

	const handle = actorRow?.handle ?? 'listener';
	const albums = await getTopAlbumsForCollage(
		options.actorId,
		size,
		period,
		includeFollowersOnly,
		publicOnly
	);

	const albumSig = albums.map((a) => `${a.releaseId}:${a.playCount}:${a.coverUrl ?? ''}`).join('|');
	const cacheKey = `${options.actorId}:${handle}:${size}:${period}:${showLabels ? 1 : 0}:${publicOnly ? 'p' : includeFollowersOnly ? 'a' : 'pu'}:${albumSig}`;

	const cached = getCachedCollage(cacheKey);
	if (cached) return cached;

	const existing = inFlightCollages.get(cacheKey);
	if (existing) return existing;

	const renderPromise = (async (): Promise<CollageResult> => {
		await acquireCollageRenderSlot();
		try {
			return await renderCollageImage({ handle, albums, size, period, showLabels });
		} finally {
			releaseCollageRenderSlot();
		}
	})();

	inFlightCollages.set(cacheKey, renderPromise);
	try {
		const result = await renderPromise;
		setCachedCollage(cacheKey, result);
		return result;
	} finally {
		inFlightCollages.delete(cacheKey);
	}
}

async function renderCollageImage(params: {
	handle: string;
	albums: CollageAlbum[];
	size: CollageGridSize;
	period: StatsPeriod;
	showLabels: boolean;
}): Promise<CollageResult> {
	const { handle, albums, size, period, showLabels } = params;

	const tileSize = size === 3 ? 300 : size === 4 ? 240 : 200;
	const headerHeight = 56;
	const width = tileSize * size;
	const height = tileSize * size + headerHeight;

	const coverDataUris = await Promise.all(
		albums.map((a) => (a.coverUrl ? fetchCoverAsDataUri(a.coverUrl) : Promise.resolve(null)))
	);

	const totalSlots = size * size;
	const periodLabel =
		period === '7d' ? 'Past 7 Days' : period === '30d' ? 'Past 30 Days' : 'All Time';

	const rows: unknown[] = [];
	for (let r = 0; r < size; r++) {
		const cols: unknown[] = [];
		for (let c = 0; c < size; c++) {
			const idx = r * size + c;
			const album = idx < totalSlots ? albums[idx] : undefined;
			const coverUri = idx < coverDataUris.length ? coverDataUris[idx] : null;
			const [bgA, bgB] = TILE_PALETTE[idx % TILE_PALETTE.length];

			if (!album) {
				cols.push({
					type: 'div',
					props: {
						style: {
							width: `${tileSize}px`,
							height: `${tileSize}px`,
							display: 'flex',
							alignItems: 'center',
							justifyContent: 'center',
							backgroundColor: '#111114',
							borderRight: '1px solid #27272a',
							borderBottom: '1px solid #27272a',
							color: '#3f3f46',
							fontSize: '14px'
						},
						children: ''
					}
				});
				continue;
			}

			const tileChildren: unknown[] = [];
			if (coverUri) {
				tileChildren.push({
					type: 'img',
					props: {
						src: coverUri,
						width: tileSize,
						height: tileSize,
						style: {
							position: 'absolute',
							top: 0,
							left: 0,
							width: `${tileSize}px`,
							height: `${tileSize}px`,
							objectFit: 'cover'
						}
					}
				});
			} else {
				tileChildren.push({
					type: 'div',
					props: {
						style: {
							position: 'absolute',
							top: 0,
							left: 0,
							width: `${tileSize}px`,
							height: `${tileSize}px`,
							display: 'flex',
							flexDirection: 'column',
							justifyContent: 'center',
							alignItems: 'center',
							padding: '16px',
							textAlign: 'center',
							backgroundImage: `linear-gradient(135deg, ${bgA}, ${bgB})`
						},
						children: [
							{
								type: 'div',
								props: {
									style: {
										color: '#f4f4f5',
										fontSize: size === 5 ? '13px' : '16px',
										fontWeight: 700,
										lineHeight: 1.25
									},
									children: truncateText(album.albumName, 32)
								}
							},
							{
								type: 'div',
								props: {
									style: {
										color: '#99f6e4',
										fontSize: size === 5 ? '11px' : '13px',
										marginTop: '6px'
									},
									children: truncateText(album.artistName, 28)
								}
							}
						]
					}
				});
			}

			if (showLabels) {
				tileChildren.push({
					type: 'div',
					props: {
						style: {
							position: 'absolute',
							left: 0,
							right: 0,
							bottom: 0,
							display: 'flex',
							flexDirection: 'column',
							padding: size === 5 ? '6px 8px' : '8px 10px',
							backgroundImage:
								'linear-gradient(180deg, rgba(9,9,11,0) 0%, rgba(9,9,11,0.88) 45%, rgba(9,9,11,0.96) 100%)'
						},
						children: [
							{
								type: 'div',
								props: {
									style: {
										color: '#fafafa',
										fontSize: size === 5 ? '11px' : '13px',
										fontWeight: 700,
										lineHeight: 1.2
									},
									children: truncateText(album.albumName, size === 5 ? 20 : 28)
								}
							},
							{
								type: 'div',
								props: {
									style: {
										display: 'flex',
										justifyContent: 'space-between',
										marginTop: '2px',
										color: '#d4d4d8',
										fontSize: size === 5 ? '10px' : '11px'
									},
									children: [
										{
											type: 'span',
											props: { children: truncateText(album.artistName, size === 5 ? 14 : 20) }
										},
										{
											type: 'span',
											props: {
												style: { color: '#2dd4bf', fontWeight: 700 },
												children: `${album.playCount}x`
											}
										}
									]
								}
							}
						]
					}
				});
			}

			cols.push({
				type: 'div',
				props: {
					style: {
						position: 'relative',
						width: `${tileSize}px`,
						height: `${tileSize}px`,
						display: 'flex',
						overflow: 'hidden',
						borderRight: '1px solid #27272a',
						borderBottom: '1px solid #27272a'
					},
					children: tileChildren
				}
			});
		}

		rows.push({
			type: 'div',
			props: {
				style: {
					display: 'flex',
					flexDirection: 'row',
					width: `${width}px`,
					height: `${tileSize}px`
				},
				children: cols
			}
		});
	}

	const tree = {
		type: 'div',
		props: {
			style: {
				width: `${width}px`,
				height: `${height}px`,
				display: 'flex',
				flexDirection: 'column',
				backgroundColor: '#09090b',
				fontFamily: 'Inter'
			},
			children: [
				{
					type: 'div',
					props: {
						style: {
							width: `${width}px`,
							height: `${headerHeight}px`,
							display: 'flex',
							alignItems: 'center',
							justifyContent: 'space-between',
							padding: '0 20px',
							backgroundColor: '#09090b',
							borderBottom: '1px solid #27272a'
						},
						children: [
							{
								type: 'div',
								props: {
									style: {
										display: 'flex',
										alignItems: 'center',
										gap: '10px'
									},
									children: [
										{
											type: 'span',
											props: {
												style: { color: '#2dd4bf', fontSize: '18px', fontWeight: 700 },
												children: 'FediScrobble'
											}
										},
										{
											type: 'span',
											props: {
												style: { color: '#a1a1aa', fontSize: '14px' },
												children: truncateText(handle, 34)
											}
										}
									]
								}
							},
							{
								type: 'span',
								props: {
									style: { color: '#d4d4d8', fontSize: '13px', fontWeight: 700 },
									children: `${size}x${size} · ${periodLabel}`
								}
							}
						]
					}
				},
				...rows
			]
		}
	};

	const fonts = await loadSatoriFonts();
	const svg = await satori(tree as Parameters<typeof satori>[0], {
		width,
		height,
		fonts
	});

	const rendered = await renderAsync(svg, {
		fitTo: { mode: 'width', value: width }
	});
	const png = Buffer.from(rendered.asPng());
	const altText = buildCollageAltText(handle, albums, size, period);

	return {
		png,
		altText,
		albums,
		size,
		period
	};
}
