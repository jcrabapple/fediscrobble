import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const layoutCssPath = resolve(dirname(fileURLToPath(import.meta.url)), 'layout.css');
const layoutCss = readFileSync(layoutCssPath, 'utf8');

function listSvelteFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const fullPath = join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...listSvelteFiles(fullPath));
		} else if (entry.isFile() && entry.name.endsWith('.svelte')) {
			results.push(fullPath);
		}
	}
	return results.sort();
}

function extractOpeningAnchorTags(source: string): string[] {
	const tags: string[] = [];
	const openAnchorRe = /<a(?=[\s>])/g;
	let match: RegExpExecArray | null;
	while ((match = openAnchorRe.exec(source)) !== null) {
		let i = match.index + 2;
		let quote: '"' | "'" | null = null;
		let braceDepth = 0;
		while (i < source.length) {
			const ch = source[i];
			if (quote) {
				if (ch === '\\') {
					i += 2;
					continue;
				}
				if (ch === quote) quote = null;
			} else {
				if (ch === '"' || ch === "'") {
					quote = ch;
				} else if (ch === '{') {
					braceDepth += 1;
				} else if (ch === '}') {
					braceDepth = Math.max(0, braceDepth - 1);
				} else if (ch === '>' && braceDepth === 0) {
					tags.push(source.slice(match.index, i + 1));
					openAnchorRe.lastIndex = i + 1;
					break;
				}
			}
			i += 1;
		}
	}
	return tags;
}

type Rgb = [number, number, number];

function parseHex(hex: string): Rgb {
	const normalized = hex.trim().replace(/^#/, '');
	if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
		throw new Error(`Expected 6-digit hex color, got "${hex}"`);
	}
	return [
		Number.parseInt(normalized.slice(0, 2), 16),
		Number.parseInt(normalized.slice(2, 4), 16),
		Number.parseInt(normalized.slice(4, 6), 16)
	];
}

function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
	return [
		Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
		Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
		Math.round(fg[2] * alpha + bg[2] * (1 - alpha))
	];
}

function linearizeChannel(channel: number): number {
	const srgb = channel / 255;
	return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([r, g, b]: Rgb): number {
	return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
	const l1 = relativeLuminance(a);
	const l2 = relativeLuminance(b);
	const lighter = Math.max(l1, l2);
	const darker = Math.min(l1, l2);
	return (lighter + 0.05) / (darker + 0.05);
}

function extractRootToken(css: string, name: string): string {
	const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
	if (!rootMatch) throw new Error('Missing :root block in layout.css');
	const tokenMatch = rootMatch[1].match(new RegExp(`${name}:\\s*([^;]+);`));
	if (!tokenMatch) throw new Error(`Missing token ${name} in :root`);
	return tokenMatch[1].trim();
}

describe('layout.css destructive ghost button contrast', () => {
	it('declares --fs-danger-border as a static hex token and wires it to .fs-btn-danger-ghost', () => {
		const dangerBorder = extractRootToken(layoutCss, '--fs-danger-border');
		expect(dangerBorder).toBe('#b96474');

		const restingBlock = layoutCss.match(/\.fs-btn-danger-ghost\s*\{([\s\S]*?)\}/);
		expect(restingBlock?.[1]).toContain('border: 1px solid var(--fs-danger-border);');
		expect(restingBlock?.[1]).toContain(
			'background-color: color-mix(in oklab, var(--fs-surface-raised) 72%, transparent);'
		);
		expect(restingBlock?.[1]).toContain('color: var(--fs-muted);');

		const hoverBlock = layoutCss.match(
			/\.fs-btn-danger-ghost:hover:not\(:disabled\)\s*\{([\s\S]*?)\}/
		);
		expect(hoverBlock?.[1]).toContain('border-color: var(--fs-danger);');
		expect(hoverBlock?.[1]).toContain(
			'background-color: color-mix(in oklab, var(--fs-danger) 12%, transparent);'
		);
		expect(hoverBlock?.[1]).toContain('color: var(--fs-danger);');

		const focusRing = extractRootToken(layoutCss, '--fs-focus-ring');
		expect(focusRing).toBe('var(--fs-accent)');

		const focusBlock = layoutCss.match(/:where\([^)]*\):focus-visible\s*\{([\s\S]*?)\}/);
		expect(focusBlock?.[1]).toContain('outline: 2px solid var(--fs-focus-ring);');

		const forcedColorsBlock = layoutCss.match(
			/@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/
		);
		expect(forcedColorsBlock?.[1]).toContain('.fs-btn-danger-ghost');
		expect(forcedColorsBlock?.[1]).toContain('border: 1px solid ButtonText;');
	});

	it('meets WCAG 2.2 SC 1.4.11 (>= 3.0:1) for resting and hover borders and SC 1.4.3 (>= 4.5:1) for text', () => {
		const bg = parseHex(extractRootToken(layoutCss, '--fs-bg'));
		const surface = parseHex(extractRootToken(layoutCss, '--fs-surface'));
		const surfaceRaised = parseHex(extractRootToken(layoutCss, '--fs-surface-raised'));
		const muted = parseHex(extractRootToken(layoutCss, '--fs-muted'));
		const danger = parseHex(extractRootToken(layoutCss, '--fs-danger'));
		const dangerBorder = parseHex(extractRootToken(layoutCss, '--fs-danger-border'));
		const accent = parseHex(extractRootToken(layoutCss, '--fs-accent'));

		const panel = compositeOver(surface, 0.92, bg);
		const restingFillOnSurface = compositeOver(surfaceRaised, 0.72, surface);
		const restingFillOnPanel = compositeOver(surfaceRaised, 0.72, panel);
		const hoverFillOnSurface = compositeOver(danger, 0.12, surface);
		const hoverFillOnPanel = compositeOver(danger, 0.12, panel);

		// Resting border contrast (WCAG 2.2 SC 1.4.11 >= 3.0:1)
		expect(contrastRatio(dangerBorder, surface)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(dangerBorder, panel)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(dangerBorder, bg)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(dangerBorder, restingFillOnSurface)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(dangerBorder, restingFillOnPanel)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(dangerBorder, surfaceRaised)).toBeGreaterThanOrEqual(3.0);

		// Hover border contrast (WCAG 2.2 SC 1.4.11 >= 3.0:1)
		expect(contrastRatio(danger, surface)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(danger, panel)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(danger, bg)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(danger, hoverFillOnSurface)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(danger, hoverFillOnPanel)).toBeGreaterThanOrEqual(3.0);

		// Label text contrast (WCAG 2.2 SC 1.4.3 >= 4.5:1)
		expect(contrastRatio(muted, restingFillOnSurface)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(muted, restingFillOnPanel)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(danger, hoverFillOnSurface)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(danger, hoverFillOnPanel)).toBeGreaterThanOrEqual(4.5);

		// Focus indicator contrast (WCAG 2.2 SC 1.4.11 >= 3.0:1)
		expect(contrastRatio(accent, surface)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(accent, panel)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(accent, bg)).toBeGreaterThanOrEqual(3.0);
	});

	it('meets WCAG 2.2 SC 1.4.11 (>= 3.0:1) for light-surface --fs-focus-ring override (#0f766e)', () => {
		const lightFocusRing = parseHex('#0f766e');
		const slate50 = parseHex('#f8fafc');
		const teal50 = parseHex('#f0fdfa');
		const white = parseHex('#ffffff');

		expect(contrastRatio(lightFocusRing, slate50)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(lightFocusRing, teal50)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(lightFocusRing, white)).toBeGreaterThanOrEqual(3.0);
	});
});

describe('layout.css inline link styling (.fs-link)', () => {
	it('defines persistent resting underline, hover/focus-visible styles, and forced-colors rules', () => {
		const restingBlock = layoutCss.match(/\.fs-link\s*\{([\s\S]*?)\}/);
		expect(restingBlock?.[1]).toContain('color: var(--fs-accent);');
		expect(restingBlock?.[1]).toContain('text-decoration-line: underline;');
		expect(restingBlock?.[1]).toContain('text-decoration-thickness: 1px;');
		expect(restingBlock?.[1]).toContain('text-underline-offset: 0.18em;');
		expect(restingBlock?.[1]).toContain('text-decoration-skip-ink: auto;');

		const interactiveBlock = layoutCss.match(
			/\.fs-link:hover,\s*\.fs-link:focus-visible\s*\{([\s\S]*?)\}/
		);
		expect(interactiveBlock?.[1]).toContain('color: var(--fs-accent-hover);');
		expect(interactiveBlock?.[1]).toContain('text-decoration-thickness: 2px;');

		const focusBlock = layoutCss.match(/:where\([^)]*\):focus-visible\s*\{([\s\S]*?)\}/);
		expect(focusBlock?.[1]).toContain('outline: 2px solid var(--fs-focus-ring);');

		const forcedColorsBlock = layoutCss.match(
			/@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/
		);
		expect(forcedColorsBlock?.[1]).toContain('.fs-link');
		expect(forcedColorsBlock?.[1]).toContain('.fs-link-muted');
		expect(forcedColorsBlock?.[1]).toContain('color: LinkText;');
		expect(forcedColorsBlock?.[1]).toContain('text-decoration-line: underline;');
	});

	it('defines .fs-link-muted with resting underline, hover/focus-visible styles, and forced-colors rules', () => {
		const mutedRestingBlock = layoutCss.match(/\.fs-link-muted\s*\{([\s\S]*?)\}/);
		expect(mutedRestingBlock?.[1]).toContain('color: var(--fs-muted);');
		expect(mutedRestingBlock?.[1]).toContain('text-decoration-line: underline;');
		expect(mutedRestingBlock?.[1]).toContain('text-decoration-thickness: 1px;');
		expect(mutedRestingBlock?.[1]).toContain('text-underline-offset: 0.18em;');
		expect(mutedRestingBlock?.[1]).toContain('text-decoration-skip-ink: auto;');

		const mutedInteractiveBlock = layoutCss.match(
			/\.fs-link-muted:hover,\s*\.fs-link-muted:focus-visible\s*\{([\s\S]*?)\}/
		);
		expect(mutedInteractiveBlock?.[1]).toContain('color: var(--fs-accent);');
		expect(mutedInteractiveBlock?.[1]).toContain('text-decoration-thickness: 2px;');

		const forcedColorsBlock = layoutCss.match(
			/@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/
		);
		expect(forcedColorsBlock?.[1]).toMatch(
			/\.fs-link,\s*\.fs-link-muted\s*\{[\s\S]*?color:\s*LinkText;[\s\S]*?text-decoration-line:\s*underline;/
		);
	});

	it('applies .fs-link to inline links on home, settings, profile, friends, likes, and mobile auth routes', () => {
		const routesDir = dirname(fileURLToPath(import.meta.url));
		const homePage = readFileSync(resolve(routesDir, '+page.svelte'), 'utf8');
		const settingsPage = readFileSync(resolve(routesDir, 'settings/+page.svelte'), 'utf8');
		const userPage = readFileSync(resolve(routesDir, 'users/[identifier]/+page.svelte'), 'utf8');
		const likesPage = readFileSync(
			resolve(routesDir, 'users/[identifier]/likes/+page.svelte'),
			'utf8'
		);
		const friendsPage = readFileSync(resolve(routesDir, 'friends/+page.svelte'), 'utf8');
		const mobileAuthPage = readFileSync(resolve(routesDir, 'auth/mobile/+page.svelte'), 'utf8');

		expect(homePage.match(/class="fs-link"/g)).toHaveLength(5);
		expect(settingsPage.match(/class="fs-link"/g)).toHaveLength(4);
		expect(userPage).toContain('class="fs-link"');
		expect(userPage).toContain('class="fs-meta fs-link"');
		expect(likesPage).toContain('class="fs-link text-[var(--fs-ink)]"');
		expect(likesPage).toContain('class="fs-link-muted"');
		expect(friendsPage).toContain('class="fs-link"');
		expect(mobileAuthPage).toContain('class="fs-meta fs-link fs-link-muted"');

		// None of the Android app or Listening room inline links rely on hover:underline alone
		expect(homePage).not.toMatch(/fediscrobble-android[\s\S]{0,160}hover:underline/);
		expect(settingsPage).not.toMatch(/fediscrobble-android[\s\S]{0,160}hover:underline/);
		expect(settingsPage).not.toMatch(/resolve\('\/friends'\)[\s\S]{0,80}hover:underline/);
		expect(settingsPage).not.toMatch(/resolve\('\/developers'\)[\s\S]{0,80}hover:underline/);
	});

	it('prevents route anchor elements from using hover:underline without .fs-link', () => {
		const routesDir = dirname(fileURLToPath(import.meta.url));
		const violations: string[] = [];

		for (const filePath of listSvelteFiles(routesDir)) {
			const source = readFileSync(filePath, 'utf8');
			for (const tag of extractOpeningAnchorTags(source)) {
				if (tag.includes('hover:underline') && !/\bfs-link\b/.test(tag)) {
					violations.push(`${relative(routesDir, filePath)}: ${tag.replace(/\s+/g, ' ')}`);
				}
			}
		}

		expect(violations).toEqual([]);
	});

	it('keeps decorative AlbumArt call sites, fallback monograms, and directional arrows hidden from assistive technology', () => {
		const routesDir = dirname(fileURLToPath(import.meta.url));
		const paginationPath = resolve(routesDir, '../lib/components/PaginationControls.svelte');
		const paginationSource = readFileSync(paginationPath, 'utf8');

		expect(paginationSource).toContain("prevLabel = 'Previous'");
		expect(paginationSource).toContain("nextLabel = 'Next'");
		expect(paginationSource).toContain('<span aria-hidden="true">←</span>');
		expect(paginationSource).toContain('<span aria-hidden="true">→</span>');

		const albumArtViolations: string[] = [];
		for (const filePath of listSvelteFiles(routesDir)) {
			const source = readFileSync(filePath, 'utf8');
			const matches = source.matchAll(/<AlbumArt\b([\s\S]*?)\/>/g);
			for (const match of matches) {
				const attrs = match[1];
				const altAttr = attrs.match(/\balt\s*=\s*(\{[\s\S]*?\}|"[^"]*"|'[^']*')/);
				if (altAttr && altAttr[1] !== '""' && altAttr[1] !== "''") {
					albumArtViolations.push(`${relative(routesDir, filePath)}: alt=${altAttr[1]}`);
				}
			}
		}
		expect(albumArtViolations).toEqual([]);

		// Verify arrow glyphs in route templates are always inside aria-hidden="true" spans
		const arrowViolations: string[] = [];
		for (const filePath of listSvelteFiles(routesDir)) {
			const source = readFileSync(filePath, 'utf8');
			const stripped = source.replace(/<span\b[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/g, '');
			const lines = stripped.split('\n');
			lines.forEach((line, idx) => {
				if (/[←→↗]/.test(line)) {
					arrowViolations.push(`${relative(routesDir, filePath)}:${idx + 1}: ${line.trim()}`);
				}
			});
		}
		expect(arrowViolations).toEqual([]);
	});

	it('keeps mobile header controls at >=44px touch target height and places motion control in settings and footer', () => {
		const routesDir = dirname(fileURLToPath(import.meta.url));
		const layoutSource = readFileSync(resolve(routesDir, '+layout.svelte'), 'utf8');
		const settingsSource = readFileSync(resolve(routesDir, 'settings/+page.svelte'), 'utf8');
		const searchSource = readFileSync(
			resolve(routesDir, '../lib/components/SearchTypeahead.svelte'),
			'utf8'
		);

		const headerMatch = layoutSource.match(/<header[\s\S]*?<\/header>/);
		const footerMatch = layoutSource.match(/<footer[\s\S]*?<\/footer>/);

		expect(layoutCss).toMatch(/\.fs-nav-link\s*\{[\s\S]*?min-height:\s*2\.75rem;/);
		expect(headerMatch?.[0]).not.toContain('<MotionToggle');
		expect(footerMatch?.[0]).toContain('<MotionToggle');
		expect(settingsSource).toContain('id="settings-reduce-motion"');
		expect(settingsSource).toContain('setMotionReduced');
		expect(searchSource).toContain('min-h-11 min-w-11');
		expect(layoutSource).toContain('fs-btn-primary min-h-11 whitespace-nowrap');
	});
});

describe('layout.css secondary button and pill tokens (.fs-btn-secondary, .fs-pill)', () => {
	it('defines .fs-btn-secondary with raised surface, visible border, link safety, states, and forced-colors support', () => {
		const restingBlock = layoutCss.match(/\.fs-btn-secondary\s*\{([\s\S]*?)\}/);
		expect(restingBlock?.[1]).toContain('display: inline-flex;');
		expect(restingBlock?.[1]).toContain('align-items: center;');
		expect(restingBlock?.[1]).toContain('justify-content: center;');
		expect(restingBlock?.[1]).toContain('border: 1px solid var(--fs-control-border);');
		expect(restingBlock?.[1]).toContain('background-color: var(--fs-surface-raised);');
		expect(restingBlock?.[1]).toContain('color: var(--fs-ink);');
		expect(restingBlock?.[1]).toContain('text-decoration: none;');

		const hoverBlock = layoutCss.match(
			/\.fs-btn-secondary:hover:not\(:disabled\):not\(\[aria-disabled='true'\]\)\s*\{([\s\S]*?)\}/
		);
		expect(hoverBlock?.[1]).toContain('background-color: #212a3b;');
		expect(hoverBlock?.[1]).toContain('border-color:');

		const activeBlock = layoutCss.match(
			/\.fs-btn-secondary:active:not\(:disabled\):not\(\[aria-disabled='true'\]\)\s*\{([\s\S]*?)\}/
		);
		expect(activeBlock?.[1]).toContain('transform: scale(0.98);');

		const disabledBlock = layoutCss.match(
			/\.fs-btn-secondary:disabled,\s*\.fs-btn-secondary\[aria-disabled='true'\]\s*\{([\s\S]*?)\}/
		);
		expect(disabledBlock?.[1]).toContain('opacity: 0.55;');
		expect(disabledBlock?.[1]).toContain('cursor: not-allowed;');

		const forcedColorsBlock = layoutCss.match(
			/@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/
		);
		expect(forcedColorsBlock?.[1]).toContain('.fs-btn-secondary');
		expect(forcedColorsBlock?.[1]).toContain('.fs-pill');
	});

	it('defines .fs-pill with full pill radius, surface fill, visible border, and anchor/list-item hover states', () => {
		const restingBlock = layoutCss.match(/\.fs-pill\s*\{([\s\S]*?)\}/);
		expect(restingBlock?.[1]).toContain('display: inline-flex;');
		expect(restingBlock?.[1]).toContain('align-items: center;');
		expect(restingBlock?.[1]).toContain('border-radius: 9999px;');
		expect(restingBlock?.[1]).toContain('border: 1px solid var(--fs-control-border);');
		expect(restingBlock?.[1]).toContain('background-color: var(--fs-surface-raised);');
		expect(restingBlock?.[1]).toContain('color: var(--fs-ink);');
		expect(restingBlock?.[1]).toContain('text-decoration: none;');

		expect(layoutCss).toMatch(/a\.fs-pill:hover,\s*li\.fs-pill:hover\s*\{/);
		expect(layoutCss).toMatch(/a\.fs-pill:hover\s*\{[\s\S]*?color:\s*var\(--fs-accent\);/);
		expect(layoutCss).toMatch(/li\.fs-pill a:hover\s*\{[\s\S]*?color:\s*var\(--fs-accent\);/);
		expect(layoutCss).toMatch(/li\.fs-pill button\s*\{/);
	});

	it('meets WCAG 2.2 SC 1.4.11 (>= 3.0:1) border contrast and SC 1.4.3 (>= 4.5:1) text contrast for .fs-btn-secondary and .fs-pill', () => {
		const bg = parseHex(extractRootToken(layoutCss, '--fs-bg'));
		const surface = parseHex(extractRootToken(layoutCss, '--fs-surface'));
		const surfaceRaised = parseHex(extractRootToken(layoutCss, '--fs-surface-raised'));
		const hoverFill = parseHex('#212a3b');
		const controlBorder = parseHex(extractRootToken(layoutCss, '--fs-control-border'));
		const ink = parseHex(extractRootToken(layoutCss, '--fs-ink'));
		const muted = parseHex(extractRootToken(layoutCss, '--fs-muted'));
		const accent = parseHex(extractRootToken(layoutCss, '--fs-accent'));
		const panel = compositeOver(surface, 0.92, bg);

		// Control boundary contrast (>= 3.0:1)
		expect(contrastRatio(controlBorder, bg)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(controlBorder, surface)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(controlBorder, panel)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(controlBorder, surfaceRaised)).toBeGreaterThanOrEqual(3.0);
		expect(contrastRatio(controlBorder, hoverFill)).toBeGreaterThanOrEqual(3.0);

		// Text contrast (>= 4.5:1)
		expect(contrastRatio(ink, surfaceRaised)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(ink, hoverFill)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(muted, surfaceRaised)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(muted, hoverFill)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(accent, hoverFill)).toBeGreaterThanOrEqual(4.5);
	});

	it('defines every fs-* class token referenced in src/**/*.svelte in layout.css or a component style block', () => {
		const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
		const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
		const definedInLayout = new Set(
			Array.from(stripCssComments(layoutCss).matchAll(/\.fs-[a-z0-9-]+/g), (match) =>
				match[0].slice(1)
			)
		);

		const undefinedUsages: string[] = [];
		for (const filePath of listSvelteFiles(srcDir)) {
			const source = readFileSync(filePath, 'utf8');
			const definedInComponent = new Set<string>();
			for (const styleMatch of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
				for (const selectorMatch of stripCssComments(styleMatch[1]).matchAll(/\.fs-[a-z0-9-]+/g)) {
					definedInComponent.add(selectorMatch[0].slice(1));
				}
			}

			const markupOnly = source
				.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
				.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '')
				.replace(/<!--[\s\S]*?-->/g, '');

			const referencedTokens = new Set(
				Array.from(markupOnly.matchAll(/(?<!-)\bfs-[a-z0-9-]+/g), (match) => match[0]).filter(
					(token) => !token.endsWith('-')
				)
			);

			for (const token of referencedTokens) {
				if (!definedInLayout.has(token) && !definedInComponent.has(token)) {
					undefinedUsages.push(`${relative(srcDir, filePath)}: .${token}`);
				}
			}
		}

		expect(undefinedUsages).toEqual([]);
	});

	it('wraps artist and album metadata cleanly on spin rows without truncating album names', () => {
		const routesDir = dirname(fileURLToPath(import.meta.url));
		const fullWidthFeedFiles = ['+page.svelte', 'friends/+page.svelte', 'listens/+page.svelte'];
		const allSpinFiles = [
			...fullWidthFeedFiles,
			'users/[identifier]/+page.svelte',
			'users/[identifier]/likes/+page.svelte'
		];

		for (const relPath of fullWidthFeedFiles) {
			const source = readFileSync(resolve(routesDir, relPath), 'utf8');
			expect(source, `${relPath} should use top-aligned full-width flex rows`).toContain(
				'<li class="flex items-start gap-3.5 px-4 py-3.5">'
			);
			expect(source, `${relPath} should let text column flex to fill remaining width`).toContain(
				'<div class="min-w-0 flex-1">'
			);
		}

		for (const relPath of allSpinFiles) {
			const source = readFileSync(resolve(routesDir, relPath), 'utf8');
			expect(source, `${relPath} should not truncate artist/album metadata paragraphs`).not.toMatch(
				/<p\s+class="fs-meta\s+truncate\s+text-\[var\(--fs-muted\)\]">[\s\S]{0,220}albumName|<p\s+class="fs-meta\s+truncate\s+text-\[var\(--fs-muted\)\]">[\s\S]{0,220}\.album\b/
			);
			expect(
				source,
				`${relPath} should wrap artist/album metadata with anywhere overflow-wrap`
			).toContain('<p class="fs-meta [overflow-wrap:anywhere] text-[var(--fs-muted)]">');
		}
	});
});
