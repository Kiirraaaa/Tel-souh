#!/usr/bin/env node
/**
 * Films a short visit of the app (web build, iPhone size) the way a person would use it:
 * welcome → map → the sheet → a place → prayer times and the qibla → settings → dark theme.
 * The result is the animated picture shown at the top of the README.
 *
 *   npm run build:web && npm run demo        →  docs/captures/visite.gif (+ visite.mp4)
 *
 * Nothing external is contacted: sample places stand in for OpenStreetMap and the map
 * background is a drawn street grid. Requires Playwright with Chromium (as the browser tests
 * do) and `ffmpeg` to turn the recording into a GIF and an MP4.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { serveBuild } from '../e2e/support.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('No web build found. Run "npm run build:web" first.');
  process.exit(2);
}
const captures = join(root, 'docs', 'captures');
const out = mkdtempSync(join(tmpdir(), 'ou-prier-visite-'));
const server = await serveBuild(dist);

const HERE = { latitude: 45.5019, longitude: -73.5674, accuracy: 20 };
const NOON = new Date('2026-11-11T17:30:00Z'); // 12:30 in Montréal
const worship = (extra) => ({ amenity: 'place_of_worship', religion: 'muslim', ...extra });
const OVERPASS = {
  osm3s: { timestamp_osm_base: '2026-11-11T16:00:00Z' },
  elements: [
    {
      type: 'node',
      id: 1,
      lat: 45.5046,
      lon: -73.5712,
      tags: worship({
        name: 'Mosquée du Centre-Ville',
        'addr:housenumber': '1245',
        'addr:street': 'Rue Saint-Dominique',
        'addr:city': 'Montréal',
        wheelchair: 'yes',
        opening_hours: 'Mo-Su 05:00-22:00',
      }),
    },
    {
      type: 'way',
      id: 2,
      center: { lat: 45.4978, lon: -73.5628 },
      tags: worship({ name: 'Centre islamique Al-Nour' }),
    },
    {
      type: 'node',
      id: 3,
      lat: 45.5003,
      lon: -73.5751,
      tags: worship({ name: 'Musalla Concordia', place_of_worship: 'musalla' }),
    },
    {
      type: 'node',
      id: 4,
      lat: 45.5068,
      lon: -73.5629,
      tags: {
        amenity: 'place_of_worship',
        religion: 'multifaith',
        name: 'Salle de recueillement du CHUM',
      },
    },
    {
      type: 'node',
      id: 5,
      lat: 45.5161,
      lon: -73.5546,
      tags: worship({ name: 'Mosquée Plateau' }),
    },
  ],
};
const CORS = { 'access-control-allow-origin': '*' };
// A plain drawn street grid: obviously not a real map, but pleasant to look at.
const TILE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#EAE6DC"/><path d="M0 64H256M0 192H256M64 0V256M192 0V256" stroke="#fff" stroke-width="10"/><path d="M0 128H256M128 0V256" stroke="#F7D488" stroke-width="14"/><rect x="76" y="76" width="40" height="40" rx="4" fill="#CDE6C5"/><rect x="140" y="140" width="40" height="40" rx="4" fill="#DDD8CC"/></svg>';

const W = 390;
const H = 844;
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: W, height: H },
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
  locale: 'fr-CA',
  timezoneId: 'America/Toronto',
  geolocation: HERE,
  permissions: ['geolocation'],
  colorScheme: 'light',
  recordVideo: { dir: out, size: { width: W * 2, height: H * 2 } },
});
await context.route('https://tile.openstreetmap.org/**', (route) =>
  route.fulfill({ contentType: 'image/svg+xml', body: TILE }),
);
await context.route(/https:\/\/(overpass\.private\.coffee|overpass-api\.de)\//, (route) =>
  route.fulfill({ contentType: 'application/json', headers: CORS, body: JSON.stringify(OVERPASS) }),
);
await context.route(
  (url) =>
    url.protocol.startsWith('http') &&
    url.hostname !== 'localhost' &&
    !/openstreetmap\.org|overpass/.test(url.hostname),
  (route) => route.abort(),
);

const page = await context.newPage();
page.on('pageerror', (error) => console.log('PAGE ERROR', String(error)));
await page.clock.install({ time: NOON });
const cdp = await context.newCDPSession(page);

const id = (testId) => page.getByTestId(testId);
const mapFrame = () => page.frameLocator('[data-testid="map-screen"] iframe');
const pause = (ms) => page.waitForTimeout(ms);

/** A translucent dot showing where the finger is, drawn in the top document. */
const finger = (x, y, shown = true) =>
  page.evaluate(
    ([px, py, visible]) => {
      let dot = document.getElementById('demo-finger');
      if (!dot) {
        dot = document.createElement('div');
        dot.id = 'demo-finger';
        dot.style.cssText =
          'position:fixed;z-index:2147483647;width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:18px;background:rgba(60,60,67,.28);border:2px solid rgba(255,255,255,.85);box-shadow:0 1px 6px rgba(0,0,0,.25);pointer-events:none;transition:opacity .18s, transform .12s;opacity:0;';
        document.body.appendChild(dot);
      }
      dot.style.left = `${px}px`;
      dot.style.top = `${py}px`;
      dot.style.opacity = visible ? '1' : '0';
      dot.style.transform = visible ? 'scale(1)' : 'scale(1.3)';
    },
    [x, y, shown],
  );

const centre = async (locator) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element not on screen');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Shows the finger on an element, then taps it. */
async function tap(locator, { hold = 220 } = {}) {
  const point = await centre(locator);
  await finger(point.x, point.y, true);
  await pause(hold);
  await locator.click();
  await finger(point.x, point.y, false);
}

/** A real touch drag (pointer events of type touch), with the finger shown. */
async function drag(from, to, { steps = 14, stepMs = 16, endVelocitySteps = 3 } = {}) {
  await finger(from.x, from.y, true);
  await pause(160);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: from.x, y: from.y }],
  });
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    // Ease out, but keep some speed at the end so that the release has a velocity.
    const k = i > steps - endVelocitySteps ? t : 1 - (1 - t) * (1 - t);
    const x = from.x + (to.x - from.x) * k;
    const y = from.y + (to.y - from.y) * k;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    await finger(x, y, true);
    await pause(stepMs);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await finger(to.x, to.y, false);
}

/* ------------------------------------ the visit ------------------------------------ */

await page.goto(`${server.origin}/`);
await id('welcome-screen').waitFor();
await pause(1800);
await tap(id('welcome-start'));
await id('map-screen').waitFor();
await mapFrame().locator('.pm').first().waitFor();
await pause(2200);

// The sheet: up to full height, back to half, by dragging its header.
const handle = await centre(id('places-sheet-handle'));
await drag(handle, { x: handle.x, y: 120 });
await pause(1500);
const handleFull = await centre(id('places-sheet-handle'));
await drag(handleFull, { x: handleFull.x, y: 470 });
await pause(1300);

// A place on the map: its card, then its full page.
const pin = mapFrame().locator('.pm[title="Mosquée du Centre-Ville"]');
const pinBox = await pin.boundingBox();
if (pinBox) {
  await finger(pinBox.x + pinBox.width / 2, pinBox.y + pinBox.height / 2, true);
  await pause(250);
}
await pin.click();
await finger(0, 0, false);
await id('selected-place').waitFor();
await pause(2200);
await tap(id('selected-details'));
await id('place-screen').waitFor();
await pause(1600);
await drag({ x: 195, y: 620 }, { x: 195, y: 250 }, { steps: 18 });
await pause(1500);
await drag({ x: 195, y: 300 }, { x: 195, y: 640 }, { steps: 18 });
await pause(900);
await page.goBack();
await id('map-screen').waitFor();
await pause(700);
await tap(id('selected-close'));
await pause(900);

// Prayer times and the qibla.
await tap(page.getByRole('tab', { name: 'Prières' }));
await id('prayers-screen').waitFor();
await pause(2600);
await drag({ x: 195, y: 640 }, { x: 195, y: 200 }, { steps: 20 });
await pause(2200);

// Settings, then the dark theme.
await tap(page.getByRole('tab', { name: 'Réglages' }));
await id('settings-screen').waitFor();
await pause(1500);
await drag({ x: 195, y: 640 }, { x: 195, y: 330 }, { steps: 18 });
await pause(900);
await id('setting-theme-dark').scrollIntoViewIfNeeded();
await pause(400);
await tap(id('setting-theme-dark'));
await pause(1800);
await tap(page.getByRole('tab', { name: 'Carte' }));
await id('map-screen').waitFor();
await pause(2600);

await context.close(); // flushes the video
await browser.close();
server.close();

const recording = readdirSync(out).find((name) => name.endsWith('.webm'));
if (!recording) {
  console.error('The browser recorded nothing.');
  process.exit(1);
}
const webm = join(out, recording);
try {
  const ffmpeg = (args) =>
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  ffmpeg([
    '-i',
    webm,
    '-vf',
    'scale=780:-2',
    '-c:v',
    'libx264',
    '-preset',
    'slow',
    '-crf',
    '24',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    join(captures, 'visite.mp4'),
  ]);
  ffmpeg([
    '-i',
    webm,
    '-vf',
    'fps=10,scale=300:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4',
    join(captures, 'visite.gif'),
  ]);
  console.log(`Written: ${join(captures, 'visite.gif')} and visite.mp4`);
} catch (error) {
  console.error(`ffmpeg could not convert the recording (${String(error?.message ?? error)}).`);
  console.error(`The raw recording is here: ${webm}`);
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
