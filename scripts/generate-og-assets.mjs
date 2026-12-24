import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderAsync } from '@resvg/resvg-js';
import satori from 'satori';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const staticDir = path.join(rootDir, 'static');
const faviconSvgPath = path.join(rootDir, 'src', 'lib', 'assets', 'favicon.svg');

/**
 * Load Inter WOFF fonts from @fontsource/inter matching src/lib/server/collage.ts.
 */
async function loadInterFonts() {
	const weights = [400, 500, 600, 700];
	return Promise.all(
		weights.map(async (weight) => {
			const fontPath = require.resolve(`@fontsource/inter/files/inter-latin-${weight}-normal.woff`);
			return {
				name: 'Inter',
				data: await readFile(fontPath),
				weight,
				style: 'normal'
			};
		})
	);
}

/**
 * Wrap a single 32x32 PNG buffer in a standard PNG-in-ICO container.
 * @param {Buffer} pngBuffer
 * @returns {Buffer}
 */
function wrapPngInIco(pngBuffer) {
	const header = Buffer.alloc(6 + 16);
	// ICONDIR
	header.writeUInt16LE(0, 0); // Reserved
	header.writeUInt16LE(1, 2); // Type: 1 = ICO
	header.writeUInt16LE(1, 4); // Image count: 1
	// ICONDIRENTRY
	header.writeUInt8(32, 6); // Width: 32px
	header.writeUInt8(32, 7); // Height: 32px
	header.writeUInt8(0, 8); // Color count: 0 (true color PNG)
	header.writeUInt8(0, 9); // Reserved
	header.writeUInt16LE(1, 10); // Color planes
	header.writeUInt16LE(32, 12); // Bits per pixel
	header.writeUInt32LE(pngBuffer.length, 14); // Image size in bytes
	header.writeUInt32LE(header.length, 18); // Offset to PNG payload (22)
	return Buffer.concat([header, pngBuffer]);
}

/**
 * Extract the inner SVG markup of favicon.svg (strip outer <svg> wrapper)
 * so we can compose it cleanly onto an opaque apple-touch-icon canvas.
 * @param {string} svgSource
 * @returns {string}
 */
function extractInnerSvg(svgSource) {
	return svgSource
		.replace(/^[\s\S]*?<svg[^>]*>/i, '')
		.replace(/<\/svg>\s*$/i, '')
		.trim();
}

/**
 * Render an SVG string to a PNG buffer at the requested width.
 * @param {string} svg
 * @param {number} width
 * @returns {Promise<Buffer>}
 */
async function renderSvgToPng(svg, width) {
	const rendered = await renderAsync(svg, {
		fitTo: { mode: 'width', value: width }
	});
	return Buffer.from(rendered.asPng());
}

/**
 * Generate the 180x180 Apple Touch Icon PNG with a nocturnal background and centered vinyl disc.
 * @param {string} faviconSvg
 * @returns {Promise<Buffer>}
 */
async function generateAppleTouchIcon(faviconSvg) {
	const innerSvg = extractInnerSvg(faviconSvg);
	// Scale 64x64 favicon to 136x136 centered inside 180x180 (22px margin on each side)
	const composedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180" width="180" height="180">
  <defs>
    <radialGradient id="appleBgGlow" cx="25%" cy="20%" r="85%">
      <stop offset="0%" stop-color="#172233" />
      <stop offset="55%" stop-color="#0f141e" />
      <stop offset="100%" stop-color="#0b0e13" />
    </radialGradient>
  </defs>
  <rect width="180" height="180" fill="url(#appleBgGlow)" />
  <g transform="translate(22 22) scale(2.125)">
    ${innerSvg}
  </g>
</svg>`;
	return renderSvgToPng(composedSvg, 180);
}

/**
 * Generate the 1200x630 OpenGraph / Twitter social preview card PNG.
 * @param {string} vinylDataUri
 * @returns {Promise<Buffer>}
 */
async function generateOgCard(vinylDataUri) {
	const width = 1200;
	const height = 630;
	const fonts = await loadInterFonts();

	const pills = [
		{ label: 'ActivityPub', dot: '#2ee5b5' },
		{ label: 'ListenBrainz v1', dot: '#ff8a5b' },
		{ label: 'ATProto / teal.fm', dot: '#2ee5b5' },
		{ label: 'Listening Pills', dot: '#ff8a5b' }
	];

	const tree = {
		type: 'div',
		props: {
			style: {
				width: `${width}px`,
				height: `${height}px`,
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'center',
				backgroundColor: '#0b0e13',
				backgroundImage:
					'radial-gradient(circle at 12% 12%, rgba(46, 229, 181, 0.16), transparent 44%), radial-gradient(circle at 88% 88%, rgba(255, 138, 91, 0.14), transparent 44%)',
				fontFamily: 'Inter'
			},
			children: [
				{
					type: 'div',
					props: {
						style: {
							width: '1128px',
							height: '558px',
							display: 'flex',
							borderRadius: '26px',
							backgroundColor: '#10151f',
							backgroundImage:
								'radial-gradient(circle at 84% 40%, rgba(46, 229, 181, 0.12), transparent 46%), linear-gradient(145deg, #131a26 0%, #0e131c 62%, #151b28 100%)',
							border: '1.5px solid #263142',
							boxShadow: '0 24px 60px rgba(0, 0, 0, 0.55)'
						},
						children: [
							{
								type: 'div',
								props: {
									style: {
										display: 'flex',
										flex: 1,
										flexDirection: 'column',
										justifyContent: 'space-between',
										margin: '44px 52px 38px 52px'
									},
									children: [
										// Main content row (vertically centered above the footer)
										{
											type: 'div',
											props: {
												style: {
													display: 'flex',
													flex: 1,
													alignItems: 'center',
													justifyContent: 'space-between',
													gap: '32px'
												},
												children: [
													// Left copy column
													{
														type: 'div',
														props: {
															style: {
																display: 'flex',
																flexDirection: 'column',
																width: '704px'
															},
															children: [
																// Headline
																{
																	type: 'div',
																	props: {
																		style: {
																			display: 'flex',
																			alignItems: 'baseline',
																			fontSize: '74px',
																			fontWeight: 700,
																			letterSpacing: '-0.035em',
																			lineHeight: 1.04
																		},
																		children: [
																			{
																				type: 'span',
																				props: {
																					style: { color: '#f4f7fb' },
																					children: 'Fedi'
																				}
																			},
																			{
																				type: 'span',
																				props: {
																					style: { color: '#2ee5b5' },
																					children: 'Scrobble'
																				}
																			}
																		]
																	}
																},
																// Tagline
																{
																	type: 'div',
																	props: {
																		style: {
																			marginTop: '22px',
																			fontSize: '28px',
																			fontWeight: 600,
																			color: '#e6edf6',
																			letterSpacing: '-0.02em',
																			lineHeight: 1.28
																		},
																		children: 'Federated music scrobbling & live listening club'
																	}
																},
																// Sub-copy
																{
																	type: 'div',
																	props: {
																		style: {
																			marginTop: '18px',
																			fontSize: '22px',
																			fontWeight: 400,
																			color: '#9aa7bd',
																			lineHeight: 1.5,
																			maxWidth: '640px'
																		},
																		children:
																			'Track your plays across Mastodon, ListenBrainz, Plex, and Bluesky — zero timeline spam.'
																	}
																}
															]
														}
													},
													// Right vinyl disc emblem
													{
														type: 'div',
														props: {
															style: {
																width: '284px',
																height: '284px',
																display: 'flex',
																alignItems: 'center',
																justifyContent: 'center',
																flexShrink: 0,
																backgroundImage:
																	'radial-gradient(circle at 48% 48%, rgba(46, 229, 181, 0.22) 0%, rgba(255, 138, 91, 0.12) 48%, rgba(16, 21, 31, 0) 70%)'
															},
															children: [
																{
																	type: 'img',
																	props: {
																		src: vinylDataUri,
																		width: 240,
																		height: 240,
																		style: {
																			width: '240px',
																			height: '240px'
																		}
																	}
																}
															]
														}
													}
												]
											}
										},
										// Bottom footer row: protocol pills + domain
										{
											type: 'div',
											props: {
												style: {
													display: 'flex',
													alignItems: 'center',
													justifyContent: 'space-between',
													paddingTop: '24px',
													borderTop: '1px solid #232d3f'
												},
												children: [
													{
														type: 'div',
														props: {
															style: {
																display: 'flex',
																alignItems: 'center',
																gap: '12px'
															},
															children: pills.map((pill) => ({
																type: 'div',
																props: {
																	style: {
																		display: 'flex',
																		alignItems: 'center',
																		gap: '8px',
																		padding: '8px 16px',
																		borderRadius: '9999px',
																		backgroundColor: '#0d121b',
																		border: '1px solid #263142',
																		color: '#d4dfee',
																		fontSize: '16px',
																		fontWeight: 500
																	},
																	children: [
																		{
																			type: 'div',
																			props: {
																				style: {
																					width: '7px',
																					height: '7px',
																					borderRadius: '9999px',
																					backgroundColor: pill.dot
																				}
																			}
																		},
																		{
																			type: 'span',
																			props: {
																				children: pill.label
																			}
																		}
																	]
																}
															}))
														}
													},
													{
														type: 'div',
														props: {
															style: {
																fontSize: '21px',
																fontWeight: 600,
																color: '#2ee5b5',
																letterSpacing: '-0.01em'
															},
															children: 'fediscrobble.app'
														}
													}
												]
											}
										}
									]
								}
							}
						]
					}
				}
			]
		}
	};

	const svg = await satori(tree, { width, height, fonts });
	return renderSvgToPng(svg, width);
}

async function main() {
	await mkdir(staticDir, { recursive: true });
	const faviconSvg = await readFile(faviconSvgPath, 'utf8');

	// Render high-res vinyl icon for the OG card + 32x32 PNG for favicon.ico
	const [vinylHiResPng, favicon32Png, appleTouchPng] = await Promise.all([
		renderSvgToPng(faviconSvg, 512),
		renderSvgToPng(faviconSvg, 32),
		generateAppleTouchIcon(faviconSvg)
	]);

	const vinylDataUri = `data:image/png;base64,${vinylHiResPng.toString('base64')}`;
	const ogCardPng = await generateOgCard(vinylDataUri);
	const faviconIco = wrapPngInIco(favicon32Png);

	await Promise.all([
		writeFile(path.join(staticDir, 'og-card.png'), ogCardPng),
		writeFile(path.join(staticDir, 'apple-touch-icon.png'), appleTouchPng),
		writeFile(path.join(staticDir, 'favicon.ico'), faviconIco)
	]);

	console.log(
		`Generated static/og-card.png (${ogCardPng.length} bytes), static/apple-touch-icon.png (${appleTouchPng.length} bytes), static/favicon.ico (${faviconIco.length} bytes)`
	);
}

await main();
