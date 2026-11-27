#!/usr/bin/env node
/**
 * Draws the pins of Apple's map (iPhone) as PNG files, with the SAME artwork as the Leaflet
 * page: the teardrop, the four glyphs and the selected state all come from
 * `PIN_ART` in `src/features/map/page-script.ts` (the Leaflet page splices the same constant), and the colours from the theme (`marker*` and `text` in
 * `src/theme/tokens.ts`, what the screens pass to the map as `colors`).
 *
 *   npm run build:pins                      writes assets/map-pins/ and apple-pins.generated.ts
 *   npm run build:pins -- --sheet out.png   also writes a contact sheet of every pin (3×)
 *
 * Run it after changing the artwork or a marker colour (a unit test fails until then).
 * Requires Playwright with a Chromium build, like `scripts/build-icons.mjs`.
 *
 * Every image of one theme and kind has the same canvas, normal or selected: react-native-maps
 * loads a new image at the size of the one it replaces (`AIRMapMarker setImageSrc:`), so a
 * selected pin on a larger canvas would be squeezed into the normal one's box.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'assets', 'map-pins');

/** `PIN_ART` from page-script.ts (TypeScript, no imports): transpiled and loaded as CommonJS. */
function loadPinArt() {
  const ts = require('typescript');
  const source = readFileSync(join(root, 'src/features/map/page-script.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const dir = mkdtempSync(join(tmpdir(), 'ouprier-pins-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}');
    writeFileSync(join(dir, 'page-script.js'), outputText);
    return require(join(dir, 'page-script.js')).PIN_ART;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const art = loadPinArt();

/** The canvas (points) and where the tip lies in it: room for the selected pin and its shadow. */
const CANVAS = { width: 54, height: 66 };
const TIP = { x: 27, y: 60 };
const SCALES = [1, 2, 3];
const KINDS = ['mosque', 'prayer_room', 'community', 'mine'];
const STATES = ['normal', 'selected'];
const THEMES = ['light', 'dark'];
const TOKEN = {
  mosque: 'markerMosque',
  prayer_room: 'markerPrayerRoom',
  community: 'markerCommunity',
  mine: 'markerMine',
};

/** `lightColors` / `darkColors` of tokens.ts, read as text (the module imports react-native). */
function themeColors() {
  const source = readFileSync(join(root, 'src/theme/tokens.ts'), 'utf8');
  const block = (name) => {
    const start = source.indexOf(`export const ${name}`);
    if (start < 0) throw new Error(`${name} not found in tokens.ts`);
    return source.slice(start, source.indexOf('};', start));
  };
  const pick = (text, key) => {
    const match = new RegExp(`\\n\\s*${key}: '(#[0-9A-Fa-f]{6})'`).exec(text);
    if (!match) throw new Error(`${key} not found in tokens.ts`);
    return match[1].toUpperCase();
  };
  const colors = {};
  for (const [theme, name] of [
    ['light', 'lightColors'],
    ['dark', 'darkColors'],
  ]) {
    const text = block(name);
    colors[theme] = { ring: pick(text, 'text') };
    for (const kind of KINDS) colors[theme][kind] = pick(text, TOKEN[kind]);
  }
  return colors;
}

const fileName = (kind, theme, state) =>
  `pin-${kind.replace('_', '-')}-${theme}${state === 'selected' ? '-selected' : ''}`;

/** The pin exactly as the Leaflet page draws it (`page-script.ts` `iconFor`, `map-html.ts` CSS). */
function pinMarkup(kind, fill, ring, selected) {
  const { width, height, tip } = art;
  const ringMarkup = selected
    ? `<circle cx="${art.ring.cx}" cy="${art.ring.cy}" r="${art.ring.r}" fill="none" stroke="${ring}" stroke-width="${art.ring.width}"/>`
    : '';
  return (
    `<div class="pm${selected ? ' pm-selected' : ''}" style="position:absolute;left:${TIP.x - tip[0]}px;top:${TIP.y - tip[1]}px;width:${width}px;height:${height}px">` +
    `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    `<path d="${art.teardrop}" fill="${fill}" stroke="${art.outline}" stroke-width="${art.outlineWidth}"/>` +
    art.glyphs[kind] +
    ringMarkup +
    '</svg></div>'
  );
}

const STYLE =
  `<style>body{margin:0;background:transparent}` +
  `.pm svg{display:block;filter:${art.shadow};transform-origin:${art.transformOrigin}}` +
  `.pm-selected svg{transform:scale(${art.selectedScale})}</style>`;

const colors = themeColors();
const sheetIndex = process.argv.indexOf('--sheet');
const sheetPath = sheetIndex > 0 ? process.argv[sheetIndex + 1] : null;

mkdirSync(out, { recursive: true });
for (const file of readdirSync(out)) if (file.endsWith('.png')) rmSync(join(out, file));

const manifest = { canvas: CANVAS, tip: TIP, scales: SCALES, pins: [] };
const browser = await chromium.launch();
try {
  for (const scale of SCALES) {
    const page = await browser.newPage({ viewport: CANVAS, deviceScaleFactor: scale });
    for (const theme of THEMES) {
      for (const kind of KINDS) {
        for (const state of STATES) {
          const fill = colors[theme][kind];
          const ring = colors[theme].ring;
          await page.setContent(STYLE + pinMarkup(kind, fill, ring, state === 'selected'));
          const name = fileName(kind, theme, state);
          const suffix = scale === 1 ? '' : `@${scale}x`;
          await page.screenshot({ path: join(out, `${name}${suffix}.png`), omitBackground: true });
          if (scale === 1) {
            manifest.pins.push({
              name,
              kind,
              theme,
              state,
              fill,
              ring: state === 'selected' ? ring : null,
            });
          }
        }
      }
    }
    await page.close();
  }

  if (sheetPath) {
    const cell = { width: CANVAS.width + 16, height: CANVAS.height + 12 };
    const columns = KINDS.length * STATES.length;
    const width = cell.width * columns;
    const row = (theme, background) =>
      `<div style="position:relative;height:${cell.height}px;background:${background}">` +
      KINDS.flatMap((kind) => STATES.map((state) => ({ kind, state })))
        .map(
          ({ kind, state }, index) =>
            `<div style="position:absolute;left:${index * cell.width + 8}px;top:6px;width:${CANVAS.width}px;height:${CANVAS.height}px">` +
            pinMarkup(kind, colors[theme][kind], colors[theme].ring, state === 'selected') +
            // the coordinate: the tip must sit on this cross
            `<div style="position:absolute;left:${TIP.x - 3}px;top:${TIP.y}px;width:7px;height:1px;background:#f0f"></div>` +
            `<div style="position:absolute;left:${TIP.x}px;top:${TIP.y - 3}px;width:1px;height:7px;background:#f0f"></div>` +
            '</div>',
        )
        .join('') +
      '</div>';
    const page = await browser.newPage({
      viewport: { width, height: cell.height * 2 },
      deviceScaleFactor: 3,
    });
    // Map-like backgrounds: Apple's muted standard map, light and dark.
    await page.setContent(STYLE + row('light', '#E8E4DA') + row('dark', '#24272B'));
    await page.screenshot({ path: sheetPath });
    await page.close();
    console.log(`wrote ${sheetPath}`);
  }
} finally {
  await browser.close();
}

writeFileSync(join(out, 'pins.json'), `${JSON.stringify(manifest, null, 2)}\n`);

// The table of images, reachable only from the iPhone-only files (AppleMap.tsx).
const rel = '../../../assets/map-pins';
const lines = [
  '/* Generated by scripts/build-map-pins.mjs: do not edit. */',
  '/**',
  " * The pins of Apple's map, by theme, kind and state (1x, 2x and 3x PNG files in",
  ' * assets/map-pins). Imported by `AppleMap.tsx` only, so that the Android and web bundles do',
  ' * not contain these images.',
  ' */',
  `export const APPLE_PIN_CANVAS = { width: ${CANVAS.width}, height: ${CANVAS.height} } as const;`,
  '/** Where the tip of the pin lies in the canvas (points from its top left corner). */',
  `export const APPLE_PIN_TIP = { x: ${TIP.x}, y: ${TIP.y} } as const;`,
  '',
  'export const APPLE_PIN_IMAGES = {',
];
for (const theme of THEMES) {
  lines.push(`  ${theme}: {`);
  for (const kind of KINDS) {
    lines.push(`    ${kind}: {`);
    for (const state of STATES) {
      lines.push(
        `      ${state}: require('${rel}/${fileName(kind, theme, state)}.png') as number,`,
      );
    }
    lines.push('    },');
  }
  lines.push('  },');
}
lines.push('} as const;', '');
writeFileSync(join(root, 'src/features/map/apple-pins.generated.ts'), lines.join('\n'));
console.log(
  `wrote ${manifest.pins.length * SCALES.length} images to assets/map-pins and src/features/map/apple-pins.generated.ts`,
);
