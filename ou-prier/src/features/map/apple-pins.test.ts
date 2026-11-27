import { darkColors, lightColors } from '@/theme/tokens';

import { APPLE_PIN_CANVAS, APPLE_PIN_IMAGES, APPLE_PIN_TIP } from './apple-pins.generated';
import { PIN_ART } from './page-script';
import type { MapMarkerKind } from './types';

// Node's file system and zlib, typed by hand (the project has no Node typings; tests run in Node).
/* eslint-disable @typescript-eslint/no-require-imports */
const { readFileSync } = require('fs') as { readFileSync(path: string): Uint8Array };
const { join } = require('path') as { join(...parts: string[]): string };
const { inflateSync } = require('zlib') as { inflateSync(data: Uint8Array): Uint8Array };
/* eslint-enable @typescript-eslint/no-require-imports */

/**
 * The PNG pins of Apple's map (`scripts/build-map-pins.mjs`) must exist for every theme, kind
 * and state, at 1×, 2× and 3×, and carry the theme's current colours: the pixels themselves
 * are read, so changing a `marker*` token without running `npm run build:pins` fails here.
 */

// Jest runs from the project root.
const DIR = join(process.cwd(), 'assets', 'map-pins');
const KINDS: MapMarkerKind[] = ['mosque', 'prayer_room', 'community', 'mine'];
const THEMES = { light: lightColors, dark: darkColors } as const;
const TOKEN = {
  mosque: 'markerMosque',
  prayer_room: 'markerPrayerRoom',
  community: 'markerCommunity',
  mine: 'markerMine',
} as const;

/** A minimal decoder for the 8-bit RGBA, non-interlaced PNG files Chromium writes. */
function decodePng(file: string) {
  const data = readFileSync(file);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat: Uint8Array[] = [];
  while (offset < data.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...data.subarray(offset + 4, offset + 8));
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      if (body[8] !== 8 || body[9] !== 6 || body[12] !== 0)
        throw new Error(`unexpected PNG ${file}`);
    } else if (type === 'IDAT') idat.push(body);
    offset += 12 + length;
  }
  const joined = new Uint8Array(idat.reduce((sum, part) => sum + part.length, 0));
  idat.reduce((at, part) => (joined.set(part, at), at + part.length), 0);
  const raw = inflateSync(joined);
  const stride = width * 4;
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x];
      const left = x >= 4 ? pixels[y * stride + x - 4] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const corner = x >= 4 && y > 0 ? pixels[(y - 1) * stride + x - 4] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - corner);
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
      }
      pixels[y * stride + x] = (value + predicted) & 0xff;
    }
  }
  const at = (px: number, py: number) => {
    const i = Math.round(py) * stride + Math.round(px) * 4;
    return [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
  };
  return { width, height, at };
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** A point of the Leaflet icon's box (44 × 48), where it lands in the canvas of the PNG pin. */
function canvasPoint(x: number, y: number, selected: boolean) {
  const [tipX, tipY] = PIN_ART.tip;
  let px = x;
  let py = y;
  if (selected) {
    // `transform-origin: 50% 96%` of the 44 × 48 box, scaled as the Leaflet page does.
    const ox = PIN_ART.width * 0.5;
    const oy = PIN_ART.height * 0.96;
    px = ox + (x - ox) * PIN_ART.selectedScale;
    py = oy + (y - oy) * PIN_ART.selectedScale;
  }
  return { x: px - tipX + APPLE_PIN_TIP.x, y: py - tipY + APPLE_PIN_TIP.y };
}

function expectColour(actual: number[], hex: string, what: string) {
  const expected = rgb(hex);
  const off = Math.max(...expected.map((value, i) => Math.abs(value - actual[i])));
  if (off > 3 || actual[3] < 250) {
    throw new Error(`${what}: rgba(${actual.join(', ')}) in the image, ${hex} in the theme`);
  }
}

describe("Apple's map pins", () => {
  it('has an image for every theme, kind and state', () => {
    for (const theme of Object.keys(THEMES) as (keyof typeof THEMES)[]) {
      for (const kind of KINDS) {
        expect(APPLE_PIN_IMAGES[theme][kind].normal).toBeDefined();
        expect(APPLE_PIN_IMAGES[theme][kind].selected).toBeDefined();
      }
    }
  });

  it('keeps the tip in the middle of the canvas width, inside it, with the generated canvas', () => {
    expect(APPLE_PIN_TIP.x).toBe(APPLE_PIN_CANVAS.width / 2);
    expect(APPLE_PIN_TIP.y).toBeLessThan(APPLE_PIN_CANVAS.height);
    expect(
      Number.isInteger(APPLE_PIN_CANVAS.width) && Number.isInteger(APPLE_PIN_CANVAS.height),
    ).toBe(true);
  });

  it('bakes the theme’s colours into every file, at 1×, 2× and 3×, on one canvas', () => {
    for (const [theme, colors] of Object.entries(THEMES)) {
      for (const kind of KINDS) {
        const fill = colors[TOKEN[kind]];
        for (const selected of [false, true]) {
          const name = `pin-${kind.replace('_', '-')}-${theme}${selected ? '-selected' : ''}`;
          for (const scale of [1, 2, 3]) {
            const file = join(DIR, `${name}${scale === 1 ? '' : `@${scale}x`}.png`);
            const png = decodePng(file);
            // Same canvas for both states: the library loads a new image at the old one's size.
            expect([png.width, png.height]).toEqual([
              APPLE_PIN_CANVAS.width * scale,
              APPLE_PIN_CANVAS.height * scale,
            ]);
            // The body of the teardrop, below the glyph and inside the ring.
            const body = canvasPoint(22, 31, selected);
            expectColour(png.at(body.x * scale, body.y * scale), fill, `${name}@${scale}x fill`);
            if (selected) {
              const ring = canvasPoint(PIN_ART.ring.cx, PIN_ART.ring.cy - PIN_ART.ring.r, true);
              expectColour(
                png.at(ring.x * scale, ring.y * scale),
                colors.text,
                `${name}@${scale}x ring`,
              );
            }
            // Nothing drawn at the canvas' top corners: the artwork is not cut off.
            expect(png.at(0, 0)[3]).toBe(0);
            expect(png.at(png.width - 1, 0)[3]).toBe(0);
          }
        }
      }
    }
  });
});
