import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..', '..');
const STATIC_DIR = path.join(ROOT_DIR, 'static');
const ROUTES_DIR = path.join(ROOT_DIR, 'src', 'routes');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICO_HEADER = Buffer.from([0x00, 0x00, 0x01, 0x00]);

function readPngDimensions(buf: Buffer): { width: number; height: number } {
	expect(buf.length).toBeGreaterThanOrEqual(24);
	expect(buf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
	expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
	return {
		width: buf.readUInt32BE(16),
		height: buf.readUInt32BE(20)
	};
}

describe('static SEO & favicon assets', () => {
	it('provides static/og-card.png as a valid 1200x630 PNG', async () => {
		const buf = await readFile(path.join(STATIC_DIR, 'og-card.png'));
		expect(readPngDimensions(buf)).toEqual({ width: 1200, height: 630 });
	});

	it('provides static/apple-touch-icon.png as a valid 180x180 PNG', async () => {
		const buf = await readFile(path.join(STATIC_DIR, 'apple-touch-icon.png'));
		expect(readPngDimensions(buf)).toEqual({ width: 180, height: 180 });
	});

	it('provides static/favicon.ico with a valid ICO header and embedded 32x32 PNG', async () => {
		const buf = await readFile(path.join(STATIC_DIR, 'favicon.ico'));
		expect(buf.length).toBeGreaterThan(22);
		expect(buf.subarray(0, 4).equals(ICO_HEADER)).toBe(true);
		expect(buf.readUInt16LE(4)).toBeGreaterThanOrEqual(1);
		expect(buf.readUInt8(6)).toBe(32);
		expect(buf.readUInt8(7)).toBe(32);

		const imageOffset = buf.readUInt32LE(18);
		const imageSize = buf.readUInt32LE(14);
		const embeddedPng = buf.subarray(imageOffset, imageOffset + imageSize);
		expect(readPngDimensions(embeddedPng)).toEqual({ width: 32, height: 32 });
	});
});

describe('layout and route SEO / OpenGraph metadata', () => {
	it('links SVG, ICO, Apple touch icon, and theme-color in +layout.svelte', async () => {
		const source = await readFile(path.join(ROUTES_DIR, '+layout.svelte'), 'utf8');
		expect(source).toContain('<link rel="icon" type="image/svg+xml" href={favicon} />');
		expect(source).toContain('<link rel="icon" href="/favicon.ico" sizes="32x32" />');
		expect(source).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
		expect(source).toContain('<meta name="theme-color" content="#0b0e13" />');
	});

	it('declares full OpenGraph and Twitter card metadata on the home page', async () => {
		const source = await readFile(path.join(ROUTES_DIR, '+page.svelte'), 'utf8');
		expect(source).toContain('name="description"');
		expect(source).toContain('property="og:type" content="website"');
		expect(source).toContain('property="og:site_name" content="FediScrobble"');
		expect(source).toContain(
			'property="og:title" content="FediScrobble · Federated Music Listening Club"'
		);
		expect(source).toContain('property="og:description"');
		expect(source).toContain('property="og:url" content={`${data.publicOrigin}/`}');
		expect(source).toContain('property="og:image" content={`${data.publicOrigin}/og-card.png`}');
		expect(source).toContain('property="og:image:width" content="1200"');
		expect(source).toContain('property="og:image:height" content="630"');
		expect(source).toContain('property="og:image:alt"');
		expect(source).toContain('name="twitter:card" content="summary_large_image"');
		expect(source).toContain('name="twitter:title"');
		expect(source).toContain('name="twitter:description"');
		expect(source).toContain('name="twitter:image" content={`${data.publicOrigin}/og-card.png`}');
	});

	it('declares OpenGraph and Twitter card metadata on /developers and /compare', async () => {
		for (const route of ['developers', 'compare'] as const) {
			const source = await readFile(path.join(ROUTES_DIR, route, '+page.svelte'), 'utf8');
			expect(source).toContain('name="description"');
			expect(source).toContain('property="og:type" content="website"');
			expect(source).toContain('property="og:site_name" content="FediScrobble"');
			expect(source).toContain('property="og:title"');
			expect(source).toContain('property="og:description"');
			expect(source).toContain(`property="og:url" content={\`\${data.publicOrigin}/${route}\`}`);
			expect(source).toContain('property="og:image" content={`${data.publicOrigin}/og-card.png`}');
			expect(source).toContain('name="twitter:card" content="summary_large_image"');
		}
	});
});
