#!/usr/bin/env node
/**
 * Draws the app icons (a map pin holding a prayer niche) from one SVG and writes the PNG files
 * referenced by app.json. Run with `node scripts/build-icons.mjs` after changing the artwork.
 * Requires Playwright with a Chromium build (`npm i -D playwright` if it is not installed).
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'images');

const GREEN = '#0E6B5C';
const PIN =
  'M512 900C512 900 236 606 236 418a276 276 0 1 1 552 0C788 606 512 900 512 900z';
const NICHE = 'M408 548V404c0-74 46-128 104-158 58 30 104 84 104 158v144z';

/** The mark on a 1024 canvas; `scale` shrinks it around the centre (Android keeps a safe zone). */
function svg({ background, pin, niche, scale = 1, radius = 0 }) {
  const shift = (1024 * (1 - scale)) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
    ${background ? `<rect width="1024" height="1024" rx="${radius}" fill="${background}"/>` : ''}
    <g transform="translate(${shift} ${shift}) scale(${scale})">
      <path d="${PIN}" fill="${pin}"/>
      <path d="${NICHE}" fill="${niche}"/>
    </g>
  </svg>`;
}

const FILES = [
  { name: 'icon.png', size: 1024, art: svg({ background: GREEN, pin: '#FFFFFF', niche: GREEN, scale: 0.86 }) },
  { name: 'android-icon-foreground.png', size: 512, art: svg({ pin: '#FFFFFF', niche: GREEN, scale: 0.56 }) },
  { name: 'android-icon-background.png', size: 512, art: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${GREEN}"/></svg>` },
  // Monochrome icons are tinted by the system: only the shape matters, the niche is a hole.
  { name: 'android-icon-monochrome.png', size: 432, art: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><g transform="translate(225 225) scale(0.56)"><path fill-rule="evenodd" d="${PIN} ${NICHE}" fill="#FFFFFF"/></g></svg>` },
  { name: 'splash-icon.png', size: 512, art: svg({ pin: '#FFFFFF', niche: GREEN, scale: 0.9 }) },
  { name: 'favicon.png', size: 48, art: svg({ background: GREEN, pin: '#FFFFFF', niche: GREEN, scale: 0.8, radius: 220 }) },
];

const browser = await chromium.launch();
try {
  for (const file of FILES) {
    const page = await browser.newPage({ viewport: { width: file.size, height: file.size } });
    await page.setContent(
      `<body style="margin:0;background:transparent"><div style="width:${file.size}px;height:${file.size}px">${file.art.replace('<svg ', `<svg width="${file.size}" height="${file.size}" `)}</div></body>`,
    );
    await page.screenshot({ path: join(out, file.name), omitBackground: true });
    await page.close();
    console.log(`wrote assets/images/${file.name} (${file.size}px)`);
  }
} finally {
  await browser.close();
}
