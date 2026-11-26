#!/usr/bin/env node
/**
 * Walks through the whole app in Chromium, on the exported web build, the way a first-time
 * user would: welcome → map → place → add a place → prayer times → settings → search.
 *
 * Nothing external is contacted: map tiles, OpenStreetMap (Overpass) and the city search
 * (Photon) are answered locally with fixtures, and the phone's position and clock are fixed
 * (downtown Montréal, 11 November 2026 at 12:30, during Dhuhr).
 *
 *   npm run build:web && node e2e/app.e2e.mjs [--screenshots <dir>]
 *
 * Requires Playwright with a Chromium build (`npm i -D playwright` if it is not installed).
 */
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRunner, serveBuild, tileSvg } from './support.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('No web build found. Run "npm run build:web" first.');
  process.exit(2);
}
const server = await serveBuild(dist);
const { origin } = server;

/* ---------- fixtures ---------- */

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
    { type: 'node', id: 6, lat: 45.4992, lon: -73.5689, tags: worship({}) },
  ],
};
const PHOTON = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [2.3522, 48.8566] },
      properties: { name: 'Paris', state: 'Île-de-France', country: 'France' },
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-95.5555, 33.6609] },
      properties: { name: 'Paris', state: 'Texas', country: 'États-Unis' },
    },
  ],
};
const CORS = { 'access-control-allow-origin': '*' };

/* ---------- tiny test runner ---------- */

const { check, expect, summary } = createRunner();

const shotsDir = process.argv.includes('--screenshots')
  ? process.argv[process.argv.indexOf('--screenshots') + 1]
  : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

/* ---------- browser ---------- */

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  locale: 'fr-CA',
  timezoneId: 'America/Toronto',
  geolocation: HERE,
  permissions: ['geolocation'],
});
const requests = { overpass: [], photon: [], tiles: 0, unexpected: [] };
/** Answers every outside service locally, for one browser context. */
async function wire(context) {
  await context.route('https://tile.openstreetmap.org/**', (route) => {
    requests.tiles += 1;
    return route.fulfill({ contentType: 'image/svg+xml', body: tileSvg(route.request().url()) });
  });
  await context.route(/https:\/\/(overpass\.private\.coffee|overpass-api\.de)\//, (route) => {
    requests.overpass.push(decodeURIComponent(route.request().postData() ?? ''));
    return route.fulfill({
      contentType: 'application/json',
      headers: CORS,
      body: JSON.stringify(OVERPASS),
    });
  });
  await context.route('https://photon.komoot.io/**', (route) => {
    requests.photon.push(route.request().url());
    return route.fulfill({
      contentType: 'application/json',
      headers: CORS,
      body: JSON.stringify(PHOTON),
    });
  });
  await context.route(
    (url) =>
      url.protocol.startsWith('http') &&
      url.hostname !== 'localhost' &&
      !/openstreetmap\.org|overpass|photon\.komoot/.test(url.hostname),
    (route) => {
      requests.unexpected.push(route.request().url());
      return route.abort();
    },
  );
}
await wire(context);

const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error' && !/Failed to load resource|net::ERR/.test(message.text()))
    errors.push(message.text());
});
await page.clock.install({ time: NOON });

const id = (testId) => page.getByTestId(testId);
const mapFrame = () => page.frameLocator('[data-testid="map-screen"] iframe');
const shot = async (name) => {
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${name}.png`) });
};
/** Lets debounced work (map moves, searches) run with the installed clock. */
const settle = async (ms = 1200) => {
  await page.clock.runFor(ms);
  await page.waitForTimeout(250);
};
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
/** How many place rows are entirely inside the map screen (not under its edge). */
const rowsInView = async () => {
  const screen = await id('map-screen').boundingBox();
  let shown = 0;
  for (const row of await page.locator('[data-testid^="place-row-"]').all()) {
    const box = await row.boundingBox();
    if (box && box.y >= screen.y && box.y + box.height <= screen.y + screen.height + 0.5)
      shown += 1;
  }
  return shown;
};
/** The detent the sheet rests at, as its grabber tells screen readers (0, 1 or 2). */
const sheetDetent = async () =>
  Number(await id('places-sheet-handle').getAttribute('aria-valuenow'));
/** Lets the sheet's spring finish. */
const sheetSettles = () => page.waitForTimeout(900);
/**
 * How the choice tiles (`category-…`) of a page are laid out: labels whose words are split
 * over two lines, labels cut or taking more than two lines, rows whose tiles differ in height.
 */
const tileLayout = (target) =>
  target.evaluate(() => {
    const tiles = [...document.querySelectorAll('[data-testid^="category-"]')];
    const broken = [];
    const cut = [];
    const rows = new Map();
    for (const tile of tiles) {
      const label = [...tile.querySelectorAll('div')].find(
        (node) => node.childElementCount === 0 && node.textContent.trim(),
      );
      const node = label.firstChild;
      const words = node.textContent.split(/(\s+)/);
      let offset = 0;
      for (const word of words) {
        if (word.trim()) {
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + word.length);
          const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
          if (tops.size > 1) broken.push(word);
        }
        offset += word.length;
      }
      const style = getComputedStyle(label);
      const lines = Math.round(label.getBoundingClientRect().height / parseFloat(style.lineHeight));
      if (label.scrollHeight > label.clientHeight + 1 || lines > 2) cut.push(label.textContent);
      const box = tile.firstElementChild.getBoundingClientRect();
      const top = Math.round(tile.getBoundingClientRect().top);
      rows.set(top, [...(rows.get(top) ?? []), Math.round(box.height)]);
    }
    const uneven = [...rows.values()]
      .filter((heights) => Math.max(...heights) - Math.min(...heights) > 1)
      .map((heights) => heights.join('/'));
    return { tiles: tiles.length, broken, cut, uneven };
  });

try {
  console.log('first launch');
  await check('opens on the welcome screen in French', async () => {
    await page.goto(origin);
    await id('welcome-screen').waitFor();
    expect(
      (await text(id('welcome-screen'))).includes('Trouvez où prier'),
      'welcome title missing',
    );
    await shot('01-welcome');
  });

  await check('asks for the position, then shows the map around it', async () => {
    await id('welcome-start').click();
    await id('map-screen').waitFor();
    await mapFrame().locator('.pu-dot').waitFor();
    await settle();
    await mapFrame().locator('.pm').first().waitFor();
    expect(requests.tiles > 0, 'no tile requested');
  });

  console.log('map');
  await check(
    'lists nearby places from OpenStreetMap, nearest first, with walking times',
    async () => {
      await page.locator('[data-testid^="place-row-osm:"]').first().waitFor();
      const rows = await page.locator('[data-testid^="place-row-"]').allInnerTexts();
      expect(rows.length === 5, `rows: ${rows.length}`);
      expect((await text(id('place-count'))) === '5 lieux', await text(id('place-count')));
      const metres = rows.map((row) => Number(/(\d+) m\b/.exec(row)?.[1]));
      expect(
        metres.every((value, index) => value > 0 && (index === 0 || value >= metres[index - 1])),
        `not sorted by distance: ${metres}`,
      );
      expect(
        rows.every((row) => /min à pied/.test(row)),
        'walking time missing',
      );
      expect(
        rows.some((row) => row.includes('Mosquée du Centre-Ville')),
        'named mosque missing',
      );
      // The nearest one is unnamed in OpenStreetMap: it is shown by what it is.
      expect(
        rows[0].split('\n').some((line) => line.trim() === 'Mosquée'),
        `unnamed place: ${rows[0]}`,
      );
    },
  );

  await check(
    'asks Overpass once, for a coarse grid-aligned box that never contains the exact position',
    async () => {
      expect(requests.overpass.length === 1, `Overpass requests: ${requests.overpass.length}`);
      const box = /\[bbox:([-\d.,]+)\]/.exec(requests.overpass[0])[1].split(',').map(Number);
      expect(
        box.every((value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-6),
        `box not on the 0.1° grid: ${box}`,
      );
      expect(
        !requests.overpass[0].includes('45.5019') && !requests.overpass[0].includes('73.5674'),
        'exact position sent',
      );
    },
  );

  await check('shows the running prayer and the time left', async () => {
    const banner = await text(id('prayer-banner'));
    expect(banner.includes('Dhuhr en cours'), banner);
    expect(/reste 1 h 3\d/.test(banner), banner);
    const first = await text(page.locator('[data-testid^="place-row-"]').first());
    expect(first.includes('Atteignable à temps'), `reachability chip missing: ${first}`);
    await shot('02-map');
  });

  await check(
    'the sheet opens at half height; its grabber cycles full, collapsed, half',
    async () => {
      expect((await sheetDetent()) === 1, `detent at start: ${await sheetDetent()}`);
      const atHalf = await rowsInView();
      expect(atHalf >= 1 && atHalf < 5, `rows in view at half height: ${atHalf}`);
      expect(await id('open-search').isVisible(), 'search field');
      expect(await id('filter-mosques').isVisible(), 'filter chips under the search field');

      await id('places-sheet-handle').click();
      await sheetSettles();
      expect((await sheetDetent()) === 2, `detent after one tap: ${await sheetDetent()}`);
      const atFull = await rowsInView();
      expect(atFull > atHalf, `rows in view at full height: ${atFull} (half: ${atHalf})`);
      await shot('02-map-sheet-full');

      await id('places-sheet-handle').click();
      await sheetSettles();
      expect((await sheetDetent()) === 0, `detent after two taps: ${await sheetDetent()}`);
      expect((await rowsInView()) === 0, 'rows still in view with the sheet collapsed');
      const screen = await id('map-screen').boundingBox();
      const search = await id('open-search').boundingBox();
      expect(
        search.y + search.height <= screen.y + screen.height,
        'the search field is not visible with the sheet collapsed',
      );
      await shot('02-map-sheet-collapsed');

      await id('places-sheet-handle').click();
      await sheetSettles();
      expect((await sheetDetent()) === 1, `detent after three taps: ${await sheetDetent()}`);
      expect((await rowsInView()) === atHalf, 'not back to half height');
    },
  );

  await check('the floating buttons go away at full height, and come back', async () => {
    const shownState = () =>
      id('locate').evaluate((element) => {
        let opacity = 1;
        for (let node = element; node; node = node.parentElement)
          opacity *= Number(getComputedStyle(node).opacity);
        return { opacity, pointer: getComputedStyle(element).pointerEvents };
      });
    const before = await shownState();
    expect(before.opacity > 0.99 && before.pointer !== 'none', JSON.stringify(before));
    await id('places-sheet-handle').click();
    await sheetSettles();
    const full = await shownState();
    expect(full.opacity < 0.01, `opacity at full height: ${full.opacity}`);
    expect(full.pointer === 'none', 'the hidden buttons still take taps');
    expect(
      (await id('map-controls').getAttribute('aria-hidden')) === 'true',
      'the hidden buttons are still read out',
    );
    // Full → collapsed → half.
    await id('places-sheet-handle').click();
    await id('places-sheet-handle').click();
    await sheetSettles();
    const after = await shownState();
    expect(after.opacity > 0.99 && after.pointer !== 'none', JSON.stringify(after));
  });

  await check("at half height the map's attribution sits just above the sheet", async () => {
    const sheetTop = (await id('places-sheet-handle').boundingBox()).y;
    const attribution = mapFrame().locator('.leaflet-control-attribution');
    expect(await attribution.isVisible(), 'attribution hidden');
    const box = await attribution.boundingBox();
    expect(
      box.y + box.height <= sheetTop + 1 && box.y + box.height >= sheetTop - 30,
      `attribution ends at ${Math.round(box.y + box.height)}, sheet starts at ${Math.round(sheetTop)}`,
    );
  });

  await check('selecting a pin highlights the place above the list', async () => {
    await mapFrame().locator('.pm[title="Musalla Concordia"]').click();
    await id('selected-place').waitFor();
    expect((await text(id('selected-place'))).includes('Musalla Concordia'), 'wrong selection');
    expect((await mapFrame().locator('.pm-selected').count()) === 1, 'pin not highlighted');
  });

  await check('the place card offers directions, the full page and sharing', async () => {
    const card = await text(id('selected-place'));
    expect(card.includes('Salle de prière') && /\d+ m\b/.test(card), `card: ${card}`);
    expect(card.includes('Atteignable à temps'), `reachability missing: ${card}`);
    for (const action of ['selected-directions', 'selected-details', 'selected-share']) {
      expect(await id(action).isVisible(), `${action} missing`);
    }
    expect(
      (await id('selected-directions').innerText()).includes('Itinéraire'),
      'directions label',
    );
    await shot('02-map-selected');
    await id('selected-details').click();
    await id('place-screen').waitFor();
    expect(
      (await text(id('place-screen'))).includes('Musalla Concordia'),
      'the card opened another place',
    );
    await page.goBack();
    await id('map-screen').waitFor();
    await id('selected-place').waitFor();
  });

  await check('a place with neither address, hours nor notes gets no detail rows', async () => {
    expect((await text(id('selected-place'))).includes('Musalla Concordia'), 'wrong selection');
    expect((await id('selected-info').count()) === 0, 'detail rows for a place without details');
    expect((await id('selected-info-scroll').count()) === 0, 'an empty details area');
  });

  await check('closing the card deselects the pin and brings the list back', async () => {
    await id('selected-close').click();
    await id('selected-place').waitFor({ state: 'detached' });
    expect((await mapFrame().locator('.pm-selected').count()) === 0, 'pin still highlighted');
    await page.getByTestId('place-row-osm:node/1').click({ trial: true });
    expect((await rowsInView()) > 0, 'the list did not come back');
  });

  await check('a pin tapped with the sheet collapsed raises it to half height', async () => {
    await id('places-sheet-handle').click();
    await id('places-sheet-handle').click();
    await sheetSettles();
    expect((await sheetDetent()) === 0, 'sheet not collapsed');
    await mapFrame().locator('.pm[title="Mosquée du Centre-Ville"]').click();
    await id('selected-place').waitFor();
    await sheetSettles();
    expect((await sheetDetent()) === 1, `detent after the tap: ${await sheetDetent()}`);
    expect(
      (await text(id('selected-place'))).includes('Mosquée du Centre-Ville'),
      'wrong place in the card',
    );
    // Tapping the map background deselects too.
    await mapFrame()
      .locator('#map')
      .click({ position: { x: 200, y: 140 } });
    await id('selected-place').waitFor({ state: 'detached' });
    expect((await mapFrame().locator('.pm-selected').count()) === 0, 'pin still highlighted');
  });

  await check(
    'the card shows the address and hours under its actions, and they scroll in the sheet',
    async () => {
      await mapFrame().locator('.pm[title="Mosquée du Centre-Ville"]').click();
      await id('selected-info').waitFor();
      await sheetSettles();
      const address = await text(id('selected-info-address'));
      expect(address.includes('Saint-Dominique') && address.includes('Adresse'), address);
      const hours = await text(id('selected-info-hours'));
      expect(hours.includes('05:00') && hours.includes('Horaires'), hours);
      expect((await id('selected-info-notes').count()) === 0, 'notes row without notes');
      // Under the actions, in the order of the card.
      const actions = await id('selected-directions').boundingBox();
      const first = await id('selected-info-address').boundingBox();
      expect(first.y >= actions.y + actions.height, 'details above the actions');
      expect(first.y < (await id('selected-info-hours').boundingBox()).y, 'hours before address');
      // At half height the top of the details shows, inside the screen.
      const screen = await id('map-screen').boundingBox();
      expect(first.y < screen.y + screen.height, 'details hidden at half height');
      await shot('02-map-selected-details');

      // Scrolling the details moves them, not the sheet.
      const handleBefore = (await id('places-sheet-handle').boundingBox()).y;
      const scroller = id('selected-info-scroll');
      const scrollable = await scroller.evaluate((element) => {
        element.scrollTop = 0;
        return element.scrollHeight > element.clientHeight;
      });
      expect(scrollable, 'the details cannot scroll to their end at half height');
      // The wheel over the first row, the part of the details on screen (a hover on the whole
      // area would first scroll it into view).
      await page.mouse.move(first.x + first.width / 2, first.y + Math.min(first.height / 2, 20));
      await page.mouse.wheel(0, 120);
      await page.waitForTimeout(300);
      expect(
        (await scroller.evaluate((element) => element.scrollTop)) > 0,
        'the details did not scroll',
      );
      const handleAfter = (await id('places-sheet-handle').boundingBox()).y;
      expect(
        Math.abs(handleAfter - handleBefore) < 0.5,
        `scrolling the details moved the sheet: ${handleBefore} → ${handleAfter}`,
      );
      expect((await sheetDetent()) === 1, 'the detent changed');
      await scroller.evaluate((element) => (element.scrollTop = 0));

      // At full height, all of it is in view.
      await id('places-sheet-handle').click();
      await sheetSettles();
      const hoursBox = await id('selected-info-hours').boundingBox();
      expect(hoursBox.y + hoursBox.height <= screen.y + screen.height, 'hours cut at full height');
      await shot('02-map-selected-details-full');
      // Full → collapsed → half, then close.
      await id('places-sheet-handle').click();
      await id('places-sheet-handle').click();
      await sheetSettles();
      await id('selected-close').click();
      await id('selected-place').waitFor({ state: 'detached' });
      expect((await id('selected-info').count()) === 0, 'details left after closing');
      // The map moved with the selection: let the loads it asks for happen now.
      await settle();
    },
  );

  await check('filters by kind of place', async () => {
    // The chips live under the search field, which a place card replaces.
    if (await id('selected-close').count()) await id('selected-close').click();
    await id('filter-others').click();
    await page.getByText('Aucun lieu ne correspond à ces filtres').waitFor();
    expect((await mapFrame().locator('.pm').count()) === 0, 'pins still shown');
    await id('filter-all').click();
    await page.locator('[data-testid^="place-row-"]').first().waitFor();
    await id('filter-wheelchair').click();
    expect((await page.locator('[data-testid^="place-row-"]').count()) === 1, 'amenity filter');
    await id('filter-wheelchair').click();
  });

  console.log('place');
  await check('opens a place with its details, the qibla and directions', async () => {
    await page.getByTestId('place-row-osm:node/1').click();
    await id('place-screen').waitFor();
    const screen = await text(id('place-screen'));
    expect(screen.includes('Mosquée du Centre-Ville'), 'title');
    expect(screen.includes('1245 Rue Saint-Dominique, Montréal'), 'address');
    expect(screen.includes('Mo-Su 05:00-22:00'), 'hours');
    expect(/Qibla : 59° NE/.test(screen), `qibla: ${/Qibla[^·]{0,20}/.exec(screen)?.[0]}`);
    expect(screen.includes('Accessible en fauteuil'), 'amenity');
    expect(screen.includes('Source : OpenStreetMap'), 'source');
    expect(await id('directions').isVisible(), 'directions button');
    expect((await id('prayed-here').count()) === 0, 'OpenStreetMap places are not confirmable');
    await shot('03-place');
    await page.goBack();
    await id('map-screen').waitFor();
  });

  await check("the bar shows the place's name once the name has scrolled out of view", async () => {
    await page.getByTestId('place-row-osm:node/1').click();
    await id('place-screen').waitFor();
    /** Visible headings showing the name OUTSIDE the page's content: the navigation bar. */
    const inBar = () =>
      page.evaluate((name) => {
        const content = document.querySelector('[data-testid="place-screen"]');
        let count = 0;
        for (const heading of document.querySelectorAll('h1, h2, [role="heading"]')) {
          if (content?.contains(heading)) continue;
          if ((heading.textContent ?? '').trim() !== name) continue;
          const box = heading.getBoundingClientRect();
          if (box.width > 0 && box.height > 0) count += 1;
        }
        return count;
      }, 'Mosquée du Centre-Ville');
    /**
     * Scrolls the page's own scroll view: the nearest ancestor of the title that can scroll.
     * Through `scrollTop`, because react-native-web gives that element its own `scrollTo`
     * with other arguments.
     */
    const scrollPage = (toEnd) =>
      id('place-title').evaluate((element, end) => {
        const scrolls = (node) =>
          node.scrollHeight > node.clientHeight + 1 &&
          /auto|scroll/.test(getComputedStyle(node).overflowY);
        let node = element.parentElement;
        while (node && !scrolls(node)) node = node.parentElement;
        if (node) node.scrollTop = end ? node.scrollHeight : 0;
      }, toEnd);
    expect((await inBar()) === 0, 'the bar already shows the name before any scrolling');
    await scrollPage(true);
    await page.waitForTimeout(300);
    expect(
      (await inBar()) === 1,
      `after scrolling, the bar shows the name ${await inBar()} time(s)`,
    );
    await scrollPage(false);
    await page.waitForTimeout(300);
    expect((await inBar()) === 0, 'the name stays in the bar after scrolling back to the top');
    await page.goBack();
    await id('map-screen').waitFor();
  });

  console.log('adding a place');
  const pickFrame = () => page.frameLocator('[data-testid="pick-map"] iframe');
  /** Metres between the picked position and where the phone is, read from what is shown. */
  const shownMetres = (screen) => {
    const match = /(\d+(?:[.,]\d+)?)\s*(m|km)\b/.exec(screen);
    if (!match) return null;
    const value = Number(match[1].replace(',', '.'));
    return match[2] === 'km' ? value * 1000 : value;
  };

  await check('starts with the position, on a full-screen map with a fixed pin', async () => {
    await id('add-place').click();
    await id('position-picker').waitFor();
    expect((await id('add-screen').count()) === 0, 'the form is shown at the same time');
    await pickFrame().locator('#pick').waitFor({ state: 'visible' });
    expect((await pickFrame().locator('.pm').count()) === 0, 'other places clutter the picker');
    const box = await id('pick-map').boundingBox();
    expect(box.height > 400, `the map is only ${Math.round(box.height)} px tall`);
    expect(
      (await text(id('position-picker'))).includes('Déplacez la carte'),
      'the hint is missing',
    );
    await shot('04-pick-position');
  });

  await check('dragging the map under the pin chooses another position', async () => {
    const box = await id('pick-map').boundingBox();
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    // 180 px to the right at zoom 17 moves the pin about 150 m to the west.
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 180, from.y, { steps: 12 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await settle();
    await id('confirm-position').click();
    await id('add-screen').waitFor();
    expect((await id('position-picker').count()) === 0, 'the picker stayed on screen');
    await page.frameLocator('[data-testid="position-preview"] iframe').locator('.pm').waitFor();
    await settle(300);
    await shot('04-add-form');
  });

  await check(
    'the kind-of-place tiles keep every word whole, on two lines at most, rows level',
    async () => {
      const report = await tileLayout(page);
      expect(report.tiles >= 14, `tiles: ${report.tiles}`);
      expect(report.broken.length === 0, `words broken: ${report.broken}`);
      expect(report.cut.length === 0, `labels cut or over two lines: ${report.cut}`);
      expect(report.uneven.length === 0, `rows of uneven tiles: ${report.uneven}`);
    },
  );

  await check('refuses an incomplete place and says what is missing', async () => {
    await id('submit-place').click();
    await id('form-errors').waitFor();
    const screen = await text(id('add-screen'));
    expect(screen.split('Ce champ est obligatoire.').length - 1 === 2, 'name and kind expected');
  });

  await check('each error is shown right under the field it is about', async () => {
    const under = async (fieldId, errorId) => {
      const field = await id(fieldId).boundingBox();
      const error = await id(errorId).boundingBox();
      const gap = error.y - (field.y + field.height);
      expect(
        gap >= 0 && gap <= 24 && error.x < field.x + field.width && error.x + error.width > field.x,
        `${errorId} is not right under ${fieldId} (gap ${Math.round(gap)} px)`,
      );
    };
    await under('field-name', 'field-name-error');
    expect(
      (await text(id('field-name-error'))).endsWith('Ce champ est obligatoire.'),
      'name error text',
    );
    // The kind of place: under the last row of tiles.
    await under('category-other', 'field-category-error');
    expect(
      (await text(id('field-category-error'))).endsWith('Ce champ est obligatoire.'),
      'kind error text',
    );
    expect(await id('form-errors').isVisible(), 'the summary is not in view');
    await shot('04-add-errors');
  });

  await check('a corrected field stops being shown as wrong', async () => {
    await id('field-name').fill('  Librairie   du Savoir ');
    const screen = await text(id('add-screen'));
    expect(
      screen.split('Ce champ est obligatoire.').length - 1 === 1,
      'the name is still marked as missing',
    );
    await id('category-shop').click();
    await id('form-errors').waitFor({ state: 'detached' });
    expect(
      !(await text(id('add-screen'))).includes('Ce champ est obligatoire.'),
      'an error message stayed after everything was corrected',
    );
  });

  await check('the position can be adjusted without losing what was typed', async () => {
    await id('adjust-position').click();
    await id('position-picker').waitFor();
    await pickFrame().locator('#pick').waitFor({ state: 'visible' });
    await id('cancel-position').click();
    await id('add-screen').waitFor();
    expect(
      (await id('field-name').inputValue()) === '  Librairie   du Savoir ',
      'the name was lost',
    );
  });

  let placeUrl = '';
  await check('saves a place on the device and opens it', async () => {
    await id('amenity-ask_staff').click();
    await id('amenity-wudu').click();
    await id('field-notes').fill('Demander à la caisse, salle au fond.');
    await id('owner-consent').click();
    await shot('04-add');
    await id('submit-place').click();
    await id('place-screen').waitFor();
    const screen = await text(id('place-screen'));
    expect(screen.includes('Librairie du Savoir'), 'name not normalized');
    // The place is where the pin was dragged to, not where the phone is.
    const metres = shownMetres(screen);
    expect(metres != null && metres >= 110 && metres <= 190, `distance shown: ${metres} m`);
    expect(screen.includes('Commerce'), 'category');
    expect(screen.includes('Sur cet appareil'), 'trust badge');
    expect(screen.includes('Accord du responsable'), 'owner consent');
    expect(screen.includes('Demander à la caisse, salle au fond.'), 'notes');
    expect(screen.includes('Sur demande') && screen.includes('Ablutions possibles'), 'amenities');
    placeUrl = page.url();
    expect(/\/place\/d(%3A|:)/.test(placeUrl), `url: ${placeUrl}`);
    await shot('05-my-place');
  });

  await check('marks "I prayed here" and edits the place', async () => {
    await id('prayed-here').click();
    await page.getByText('Vous avez prié ici').waitFor();
    await id('edit-place').click();
    await id('add-screen').waitFor();
    expect((await id('field-name').inputValue()) === 'Librairie du Savoir', 'form not pre-filled');
    await id('field-name').fill('Librairie du Savoir (étage)');
    await id('submit-place').click();
    await id('add-screen').waitFor({ state: 'detached' });
    await id('place-title').getByText('Librairie du Savoir (étage)').waitFor();
    expect(
      (await id('place-screen').count()) === 1,
      'the edited place was stacked on top of its old page',
    );
    expect(
      (await text(id('place-screen'))).includes('Vous avez prié ici'),
      'the confirmation mark was lost by the edit',
    );
  });

  /** How the "I prayed here" button looks: its capsule's colour and what it tells screen readers. */
  const prayedLook = async () => {
    await page.waitForTimeout(300); // the colour change is a 200 ms transition
    return id('prayed-here').evaluate((element) => ({
      background: getComputedStyle(element.firstElementChild).backgroundColor,
      selected: element.getAttribute('aria-selected'),
    }));
  };

  await check(
    '"I prayed here" looks confirmed, stays so after a reload, and can be undone',
    async () => {
      const confirmed = await prayedLook();
      expect(confirmed.selected === 'true', `not marked as selected: ${confirmed.selected}`);
      await page.reload();
      await id('place-screen').waitFor();
      await page.getByText('Vous avez prié ici').waitFor();
      const reloaded = await prayedLook();
      expect(
        reloaded.background === confirmed.background && reloaded.selected === 'true',
        `after a reload: ${JSON.stringify(reloaded)} (before: ${JSON.stringify(confirmed)})`,
      );
      await id('prayed-here').click();
      await page.getByText("J'ai prié ici").waitFor();
      const undone = await prayedLook();
      expect(
        undone.background !== confirmed.background && undone.selected === 'false',
        `taken back but looks the same: ${JSON.stringify(undone)}`,
      );
      await id('prayed-here').click();
      await page.getByText('Vous avez prié ici').waitFor();
      expect((await prayedLook()).background === confirmed.background, 'not filled again');
    },
  );

  await check('shows the new place on the map and in the list', async () => {
    await page.goto(origin);
    await id('map-screen').waitFor();
    await settle();
    await page.locator('[data-testid^="place-row-d:"]').waitFor();
    expect((await text(id('place-count'))) === '6 lieux', await text(id('place-count')));
    await mapFrame().locator('.pm[title="Librairie du Savoir (étage)"]').waitFor();
    await id('filter-others').click();
    expect(
      (await page.locator('[data-testid^="place-row-"]').count()) === 1,
      'filter "other places"',
    );
    await id('filter-all').click();
  });

  await check('remembers everything after a reload, without asking Overpass again', async () => {
    expect((await id('welcome-screen').count()) === 0, 'welcome shown again');
    expect(
      requests.overpass.length === 1,
      `Overpass requests after reload: ${requests.overpass.length}`,
    );
  });

  console.log('prayer times');
  await check("shows today's times, a live countdown and the qibla", async () => {
    await id('prayer-banner').click();
    await id('prayers-screen').waitFor();
    const screen = await text(id('prayers-screen'));
    expect(screen.includes('Dhuhr en cours'), 'current prayer');
    for (const [key, time] of [
      ['fajr', '05:23'],
      ['sunrise', '06:48'],
      ['dhuhr', '11:39'],
      ['asr', '14:05'],
      ['maghrib', '16:28'],
      ['isha', '17:53'],
    ]) {
      const row = await text(id(`time-${key}`));
      const shown = /(\d\d):(\d\d)/.exec(row);
      const minutes = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
      expect(
        shown && Math.abs(minutes(shown[0]) - minutes(time)) <= 2,
        `${key}: ${row} (expected about ${time})`,
      );
    }
    const before = await text(id('countdown'));
    await page.clock.runFor(3000);
    const after = await text(id('countdown'));
    expect(/^1:3\d:\d\d$/.test(before) && before !== after, `countdown ${before} -> ${after}`);
    expect((await text(id('qibla-bearing'))).startsWith('59° NE'), await text(id('qibla-bearing')));
    expect(screen.includes('ISNA'), 'method');
    await shot('06-prayers');
  });

  await check('the list marks Dhuhr "en cours" and Asr, the next one, "prochaine"', async () => {
    const rows = {};
    for (const key of ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'])
      rows[key] = await text(id(`time-${key}`));
    expect(rows.asr.includes('prochaine'), `asr: ${rows.asr}`);
    expect(!rows.asr.includes('en cours'), `asr: ${rows.asr}`);
    expect(rows.dhuhr.includes('en cours'), `dhuhr: ${rows.dhuhr}`);
    expect(!rows.dhuhr.includes('prochaine'), `both labels on dhuhr: ${rows.dhuhr}`);
    const others = Object.entries(rows).filter(([key]) => key !== 'asr' && key !== 'dhuhr');
    expect(
      others.every(([, row]) => !row.includes('prochaine') && !row.includes('en cours')),
      `marked rows: ${JSON.stringify(rows)}`,
    );
    expect((await id('time-next-label').count()) === 1, 'more than one "prochaine"');
    const label = await id('time-asr').getAttribute('aria-label');
    expect(label?.endsWith('prochaine'), `asr read out as: ${label}`);
  });

  await check('the prayer ring tells assistive technology how much of Dhuhr has gone', async () => {
    const ring = page.getByRole('progressbar', { name: /Dhuhr/ });
    expect((await ring.count()) === 1, `progress bars named Dhuhr: ${await ring.count()}`);
    const value = Number(await ring.getAttribute('aria-valuenow'));
    expect(
      (await ring.getAttribute('aria-valuemin')) === '0' &&
        (await ring.getAttribute('aria-valuemax')) === '100',
      'range is not 0-100',
    );
    // 12:30 in a window from 11:39 to 14:05: about 35 % has gone.
    expect(value > 0 && value < 100 && Math.abs(value - 35) <= 2, `aria-valuenow ${value}`);
  });

  await check('the qibla dial follows the compass and says when the phone faces it', async () => {
    // A phone browser: absolute orientation events, no permission prompt (desktop Chromium
    // exposes one and refuses it).
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'fr-CA',
      timezoneId: 'America/Toronto',
      geolocation: HERE,
      permissions: ['geolocation'],
    });
    await wire(phone);
    await phone.addInitScript(() => {
      Object.defineProperty(DeviceOrientationEvent, 'requestPermission', { value: undefined });
      localStorage.setItem('ouprier:settings.v1', JSON.stringify({ onboardingDone: true }));
    });
    const other = await phone.newPage();
    other.on('pageerror', (error) => errors.push(String(error)));
    const turnTo = (heading) =>
      other.evaluate((h) => {
        window.dispatchEvent(
          new DeviceOrientationEvent('deviceorientationabsolute', {
            alpha: (360 - h) % 360,
            absolute: true,
          }),
        );
      }, heading);
    const status = async () => (await other.getByTestId('qibla-status').innerText()).trim();
    try {
      await other.goto(`${origin}/prayers`);
      await other.getByTestId('qibla-dial').waitFor();
      expect((await status()).includes('nord'), `before any reading: ${await status()}`);
      await turnTo(10);
      expect((await status()).startsWith('Tournez-vous'), `heading 10°: ${await status()}`);
      // The qibla is at 59° from Montréal: within 3° the phone faces it…
      await turnTo(57);
      expect((await status()) === 'Vous êtes face à la qibla', `heading 57°: ${await status()}`);
      // …and keeps facing it up to 8° off, so the state does not flicker…
      await turnTo(65);
      expect((await status()) === 'Vous êtes face à la qibla', `heading 65°: ${await status()}`);
      // …until it turns further away.
      await turnTo(70);
      expect((await status()).startsWith('Tournez-vous'), `heading 70°: ${await status()}`);
      const label = await other.getByTestId('qibla-dial').getAttribute('aria-label');
      expect(/59° NE/.test(label ?? ''), `dial label: ${label}`);
    } finally {
      await phone.close();
    }
  });

  console.log('settings');
  await check('changes the calculation method and the Asr rule', async () => {
    await page.getByRole('tab', { name: 'Réglages' }).click();
    await id('settings-screen').waitFor();
    await id('setting-madhab-hanafi').click();
    await page.getByRole('tab', { name: 'Prières' }).click();
    const asr = /(\d\d):(\d\d)/.exec(await text(id('time-asr')))[0];
    expect(asr >= '14:40' && asr <= '14:48', `Hanafi Asr: ${asr}`);
    await page.getByRole('tab', { name: 'Réglages' }).click();
    await id('setting-madhab-shafi').click();
  });

  await check('switches language and theme at once', async () => {
    await id('setting-language').click();
    await id('setting-language-en').click();
    await page.getByRole('tab', { name: 'Settings' }).waitFor();
    expect((await text(id('settings-screen'))).includes('Prayer times'), 'not translated');
    await id('setting-theme-dark').click();
    const background = await id('settings-screen').evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    expect(background === 'rgb(0, 0, 0)', `background: ${background}`);
    await shot('07-settings-dark-en');
    await page.getByRole('tab', { name: 'Map' }).click();
    await id('map-screen').waitFor();
    await page.waitForTimeout(300);
    expect((await mapFrame().locator('body.dark').count()) === 1, 'map not dark');
    await shot('08-map-dark');
    await page.getByRole('tab', { name: 'Settings' }).click();
    await id('setting-language').click();
    await id('setting-language-fr').click();
    await id('setting-theme-light').click();
    await page.getByRole('tab', { name: 'Réglages' }).waitFor();
  });

  await check('a choice opens in place with a check mark on the current option', async () => {
    await id('setting-highlat').click();
    await id('setting-highlat-auto-check').waitFor();
    const checks = page.locator('[data-testid^="setting-highlat-"][data-testid$="-check"]');
    expect((await checks.count()) === 1, `check marks: ${await checks.count()}`);
    expect(
      (await id('setting-highlat-auto').getAttribute('aria-checked')) === 'true',
      'current option not announced as checked',
    );
    // Choosing another moves the check mark, then the list folds away.
    await id('setting-highlat-middle').click();
    await id('setting-highlat-middle-check').waitFor({ state: 'attached' });
    await id('setting-highlat-middle').waitFor({ state: 'detached' });
    expect(
      (await text(id('setting-highlat'))).includes('Milieu de la nuit'),
      await text(id('setting-highlat')),
    );
    await id('setting-highlat').click();
    await id('setting-highlat-middle-check').waitFor();
    expect((await checks.count()) === 1, `check marks after the change: ${await checks.count()}`);
    expect((await id('setting-highlat-auto-check').count()) === 0, 'the old check mark stayed');
    await id('setting-highlat-auto').click();
    await id('setting-highlat-auto').waitFor({ state: 'detached' });
  });

  await check('the haptics switch is remembered; no map choice in a browser', async () => {
    const haptics = page.getByRole('switch', { name: 'Retours haptiques' });
    expect(await haptics.isChecked(), 'haptics should be on by default');
    await haptics.click();
    expect(!(await haptics.isChecked()), 'the switch did not turn off');
    await page.reload();
    await id('settings-screen').waitFor();
    expect(
      !(await page.getByRole('switch', { name: 'Retours haptiques' }).isChecked()),
      'haptics came back on after a reload',
    );
    // Apple's map exists on iPhone only: the browser never offers the choice.
    expect((await id('setting-map-engine').count()) === 0, 'map engine row in a browser');
    expect((await text(id('settings-screen'))).includes('Fond de carte') === false, 'map row text');
    await page.getByRole('switch', { name: 'Retours haptiques' }).click();
    expect(
      await page.getByRole('switch', { name: 'Retours haptiques' }).isChecked(),
      'haptics not back on',
    );
  });

  console.log('choosing a city');
  await check('searches a city without sending the position, and moves there', async () => {
    await id('settings-search').click();
    await id('search-screen').waitFor();
    await id('search-input').fill('pa');
    await settle(800);
    expect(requests.photon.length === 0, 'searched with fewer than 3 letters');
    await id('search-input').fill('Paris');
    await settle(800);
    await id('search-result-0').waitFor();
    expect(requests.photon.length === 1, `Photon requests: ${requests.photon.length}`);
    expect(!/[?&](lat|lon)=/.test(requests.photon[0]), 'position sent to the geocoder');
    await id('search-result-0').click();
    await id('settings-screen').waitFor();
    expect(
      (await text(id('settings-screen'))).includes('Paris, Île-de-France'),
      'city not shown in settings',
    );
    await page.getByRole('tab', { name: 'Carte' }).click();
    await id('map-screen').waitFor();
    await settle(2000);
    expect(
      (await text(id('open-search'))).includes('Autour de Paris'),
      await text(id('open-search')),
    );
    // Prayer times now follow the chosen city, and walking estimates from Montréal are gone.
    await page.getByRole('tab', { name: 'Prières' }).click();
    expect(
      (await text(id('prayers-screen'))).includes('Calculés pour Paris'),
      'times not for Paris',
    );
    await page.getByRole('tab', { name: 'Réglages' }).click();
    await id('settings-clear-city').click();
    expect(
      (await text(id('settings-screen'))).includes('Position du téléphone'),
      'device position not restored',
    );
  });

  await check('the clear button empties the search field; "Annuler" leaves', async () => {
    await id('settings-search').click();
    await id('search-screen').waitFor();
    expect((await id('search-input-clear').count()) === 0, 'a clear button on an empty field');
    await id('search-input').fill('Montréal');
    await id('search-input-clear').click();
    expect((await id('search-input').inputValue()) === '', 'the field was not emptied');
    expect((await id('search-input-clear').count()) === 0, 'the clear button stayed');
    await id('search-cancel').click();
    await id('settings-screen').waitFor();
    expect((await id('search-screen').count()) === 0, 'the search screen stayed open');
  });

  console.log('my data');
  await check('lists my places, then erases everything on request', async () => {
    await id('settings-my-places').click();
    await id('my-places-screen').waitFor();
    await page.locator('[data-testid^="my-place-d:"]').waitFor();
    await page.goBack();
    page.once('dialog', (dialog) => dialog.accept());
    await id('settings-erase').click();
    await id('settings-message').waitFor();
    expect((await text(id('settings-message'))).includes('effacées'), 'no confirmation');
    await id('settings-my-places').click();
    await page.getByText("Vous n'avez encore ajouté aucun lieu").waitFor();
    const stored = await page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => key.includes('places.device'))
        .map((key) => localStorage.getItem(key)),
    );
    expect(
      stored.every((value) => value === null || value === '[]'),
      `left in storage: ${stored}`,
    );
  });

  await check('a deleted or unknown place shows a clear message', async () => {
    await page.goto(`${origin}/place/${encodeURIComponent('d:does-not-exist')}`);
    await id('place-missing').waitFor();
    expect((await text(id('place-missing'))).includes('Lieu introuvable'), 'message');
  });

  console.log('rules and privacy');
  await check('shows the contribution rules and the privacy page', async () => {
    await page.goto(`${origin}/guidelines`);
    await id('guidelines-screen').waitFor();
    expect((await text(id('guidelines-screen'))).includes('ODbL'), 'licence clause missing');
    await page.goto(`${origin}/privacy`);
    await id('privacy-screen').waitFor();
    expect(
      (await text(id('privacy-screen'))).includes('ne sont jamais envoyées à un serveur'),
      'privacy statement missing',
    );
    // The app must not promise more than it does: the map provider sees the area on screen.
    expect(
      (await text(id('privacy-screen'))).includes('dans quel quartier vous vous trouvez'),
      'the page does not say what the map provider can tell',
    );
  });

  console.log('large screen');
  await check(
    'a desktop window with no known position shows the city and its mosques',
    async () => {
      const desktop = await browser.newContext({
        viewport: { width: 1920, height: 1080 },
        locale: 'fr-CA',
        timezoneId: 'America/Toronto',
      });
      await wire(desktop);
      const before = requests.overpass.length;
      const wide = await desktop.newPage();
      // The sample Overpass data is dated relative to NOON: on the real clock it would look stale.
      await wide.clock.install({ time: NOON });
      wide.on('pageerror', (error) => errors.push(String(error)));
      try {
        await wide.goto(origin);
        await wide.getByTestId('welcome-skip').click();
        await wide.getByTestId('map-screen').waitFor();
        // The whole city at once is a much wider area than on a phone: it must still load.
        await wide.getByTestId('place-row-osm:node/1').waitFor();
        expect(requests.overpass.length === before + 1, 'OpenStreetMap was not asked once');

        // Zoomed out to the whole region, the app says to zoom in instead of showing nothing.
        const frame = wide.frameLocator('[data-testid="map-screen"] iframe');
        for (let i = 0; i < 3; i++) {
          await frame.locator('.leaflet-control-zoom-out').click();
          await wide.waitForTimeout(350);
        }
        await wide.getByText('Zoomez pour afficher les lieux.').waitFor();
        // And zooming back in brings the places back without being stuck on the wide view.
        for (let i = 0; i < 3; i++) {
          await frame.locator('.leaflet-control-zoom-in').click();
          await wide.waitForTimeout(350);
        }
        await wide.getByText('Zoomez pour afficher les lieux.').waitFor({ state: 'detached' });
        await wide.getByTestId('place-row-osm:node/1').waitFor();
      } finally {
        await desktop.close();
      }
    },
  );

  await check('a desktop window shows the list in a floating side panel, not a sheet', async () => {
    const desktop = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: shotsDir ? 2 : 1,
      locale: 'fr-CA',
      timezoneId: 'America/Toronto',
      geolocation: HERE,
      permissions: ['geolocation'],
    });
    await wire(desktop);
    const wide = await desktop.newPage();
    // The sample Overpass data is dated relative to NOON: on the real clock it would look stale.
    await wide.clock.install({ time: NOON });
    wide.on('pageerror', (error) => errors.push(String(error)));
    try {
      await wide.goto(origin);
      await wide.getByTestId('welcome-skip').click();
      await wide.getByTestId('map-screen').waitFor();
      await wide.getByTestId('place-row-osm:node/1').waitFor();
      expect((await wide.getByTestId('places-sheet').count()) === 0, 'a sheet on a desktop');
      const panel = await wide.getByTestId('places-panel').boundingBox();
      expect(
        panel.x > 0 && panel.x < 40 && panel.width >= 340 && panel.width <= 420,
        `panel at ${Math.round(panel.x)}, ${Math.round(panel.width)} wide`,
      );
      const screen = await wide.getByTestId('map-screen').boundingBox();
      expect(
        panel.height > screen.height - 80 && panel.y > screen.y,
        `panel height ${Math.round(panel.height)}`,
      );
      const search = await wide.getByTestId('open-search').boundingBox();
      expect(search.x >= panel.x && search.x + search.width <= panel.x + panel.width, 'search');
      const locate = await wide.getByTestId('locate').boundingBox();
      expect(
        locate.x > screen.width - 120 && locate.y < screen.y + 140,
        'floating buttons not at the top trailing edge',
      );
      if (shotsDir) await wide.screenshot({ path: join(shotsDir, '09-desktop.png') });
    } finally {
      await desktop.close();
    }
  });

  console.log('map: directions, the sheet and the view');
  {
    // A phone of its own: its clock is moved forward, which the rest of the walk must not see.
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'fr-CA',
      timezoneId: 'America/Toronto',
      geolocation: HERE,
      permissions: ['geolocation'],
    });
    await wire(phone);
    await phone.addInitScript(() => {
      // Every message the map page sends (in the app) and receives (in the page).
      window.__mapEvents = [];
      window.__mapCommands = [];
      window.addEventListener('message', (event) => {
        const data = event.data;
        if (!data || data.channel !== 'ou-prier-map') return;
        if (data.event) window.__mapEvents.push(data.event);
        if (data.command) window.__mapCommands.push(data.command);
      });
      // The phone's maps app, for directions: only remember where it was asked to go.
      window.open = (url) => {
        window.__opened = String(url);
        return null;
      };
      if (window.top === window && !localStorage.getItem('ouprier:settings.v1'))
        localStorage.setItem('ouprier:settings.v1', JSON.stringify({ onboardingDone: true }));
    });
    const other = await phone.newPage();
    other.on('pageerror', (error) => errors.push(String(error)));
    await other.clock.install({ time: NOON });
    const oid = (testId) => other.getByTestId(testId);
    const frame = () => other.frameLocator('[data-testid="map-screen"] iframe');
    const run = async (ms = 1200) => {
      await other.clock.runFor(ms);
      await other.waitForTimeout(250);
    };
    const detent = async () =>
      Number(await oid('places-sheet-handle').getAttribute('aria-valuenow'));
    const mapEvents = () =>
      other.evaluate(() =>
        window.__mapEvents.filter((e) => e.type === 'regionChange').map((e) => e.region),
      );
    const mapCommands = async () => {
      const handle = await other.locator('[data-testid="map-screen"] iframe').elementHandle();
      return (await handle.contentFrame()).evaluate(() => window.__mapCommands);
    };
    const merc = (lat) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
    try {
      await other.goto(origin);
      await oid('map-screen').waitFor();
      await frame().locator('.pu-dot').waitFor();
      await run();
      await other.locator('[data-testid^="place-row-osm:"]').first().waitFor();

      await check(
        'directions from the place card close it, and the question comes back on the map',
        async () => {
          await frame().locator('.pm[title="Musalla Concordia"]').click();
          await oid('selected-place').waitFor();
          await oid('selected-directions').click();
          await oid('selected-place').waitFor({ state: 'detached' });
          const opened = await other.evaluate(() => window.__opened);
          expect(/google\.com\/maps\/dir\//.test(opened ?? ''), `directions opened: ${opened}`);
          expect((await oid('visit-yes').count()) === 0, 'asked before the person could go');
          await other.clock.fastForward('11:00');
          await oid('visit-yes').waitFor();
          const screen = await oid('map-screen').boundingBox();
          const sheetTop = (await oid('places-sheet-handle').boundingBox()).y;
          const yes = await oid('visit-yes').boundingBox();
          expect(
            yes.y >= sheetTop && yes.y + yes.height <= screen.y + screen.height,
            `the question is not in the visible part of the sheet (at ${Math.round(yes.y)})`,
          );
          expect(
            (await text(oid('places-sheet'))).includes(
              'Avez-vous pu prier à « Musalla Concordia »',
            ),
            'the question names another place',
          );
          await oid('visit-yes').click();
          await oid('visit-notice').waitFor();
          expect((await oid('visit-yes').count()) === 0, 'the question stayed after the answer');
        },
      );

      await check(
        'moving the sheet after a selection leaves the map where the person put it',
        async () => {
          expect((await detent()) === 1, `detent: ${await detent()}`);
          await frame().locator('.pm[title="Musalla Concordia"]').click();
          await oid('selected-place').waitFor();
          await run();
          // Two strokes to the left: the place goes off the screen.
          for (let i = 0; i < 2; i++) {
            await other.mouse.move(350, 300);
            await other.mouse.down();
            await other.mouse.move(150, 300, { steps: 10 });
            await other.mouse.up();
            await run(400);
          }
          await run();
          const panned = (await mapEvents()).at(-1);
          expect(
            panned.bounds.west > -73.5751,
            `the place is still in view after the pan: ${JSON.stringify(panned.bounds)}`,
          );
          const flyTos = (await mapCommands()).filter((c) => c.type === 'flyTo').length;
          const seen = (await mapEvents()).length;
          // Half → full → collapsed.
          await oid('places-sheet-handle').click();
          await oid('places-sheet-handle').click();
          await other.waitForTimeout(900);
          await run(2000);
          expect((await detent()) === 0, `detent: ${await detent()}`);
          expect(await oid('selected-place').isVisible(), 'the selection was lost');
          const after = (await mapEvents()).slice(seen);
          expect(
            after.every(
              (e) =>
                Math.abs(e.center.lat - panned.center.lat) < 1e-9 &&
                Math.abs(e.center.lng - panned.center.lng) < 1e-9,
            ),
            `the map moved: ${JSON.stringify(after.map((e) => e.center))}`,
          );
          const flyTosAfter = (await mapCommands()).filter((c) => c.type === 'flyTo').length;
          expect(flyTosAfter === flyTos, `the map was sent ${flyTosAfter - flyTos} move(s)`);
        },
      );

      await check(
        '"+" starts from the middle of what is visible once the sheet has moved',
        async () => {
          await oid('selected-close').click();
          await oid('selected-place').waitFor({ state: 'detached' });
          const view = (await mapEvents()).at(-1);
          const screen = await oid('map-screen').boundingBox();
          const covered =
            screen.y + screen.height - (await oid('places-sheet-handle').boundingBox()).y;
          // The view was reported with the sheet at half height; it is collapsed now.
          expect(
            Math.abs(view.coveredBottom - covered) > 50,
            `reported ${view.coveredBottom}, covered ${covered}: nothing to tell apart`,
          );
          await oid('add-place').click();
          await other.waitForURL(/\/add\?/);
          const params = new URL(other.url()).searchParams;
          const lat = Number(params.get('lat'));
          const lng = Number(params.get('lng'));
          const perDegree = (256 * 2 ** view.zoom) / 360;
          const above = (merc(lat) - merc(view.center.lat)) * perDegree;
          expect(
            Math.abs(above - covered / 2) <= 3 && Math.abs(lng - view.center.lng) < 1e-9,
            `start ${Math.round(above)} pt above the map centre, expected ${Math.round(covered / 2)}`,
          );
        },
      );
    } finally {
      await phone.close();
    }
  }

  console.log('whole session');
  await check('no script error, and no request to an unexpected host', async () => {
    expect(errors.length === 0, errors.slice(0, 3).join(' | '));
    expect(
      requests.unexpected.length === 0,
      `unexpected: ${[...new Set(requests.unexpected)].slice(0, 3)}`,
    );
  });
} finally {
  await browser.close();
  server.close();
}

process.exit(summary());
