#!/usr/bin/env node
/**
 * Drives the real map page in Chromium, the way the app does on each platform:
 *   - "web": inside a same-origin srcdoc iframe, talking through postMessage;
 *   - "native": as a top-level page with a stubbed `window.ReactNativeWebView`, receiving
 *     commands through the same injected script the WebView wrapper uses.
 *
 * No network is needed: tile requests are answered locally.
 *
 *   node e2e/map-page.e2e.mjs [--screenshots <dir>]
 *
 * Requires Playwright with a Chromium build (`npm i -D playwright` if it is not installed).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = require('playwright');
const ts = require('typescript');

/* ---------- load buildMapHtml straight from the TypeScript sources ---------- */

function loadMapModules() {
  const out = mkdtempSync(join(tmpdir(), 'ouprier-map-'));
  for (const name of ['map-html', 'page-script', 'leaflet-assets.generated', 'bridge-command']) {
    const source =
      name === 'bridge-command'
        ? // Only commandScript is needed from bridge-core.ts; the rest of it imports app modules.
          /export function commandScript[\s\S]*?\n}\n/.exec(
            readFileSync(join(root, 'src/features/map/bridge-core.ts'), 'utf8'),
          )[0]
        : readFileSync(join(root, `src/features/map/${name}.ts`), 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    });
    writeFileSync(join(out, `${name}.js`), outputText);
  }
  writeFileSync(join(out, 'package.json'), '{"type":"commonjs"}');
  return {
    buildMapHtml: require(join(out, 'map-html.js')).buildMapHtml,
    commandScript: require(join(out, 'bridge-command.js')).commandScript,
    MAP_CHANNEL: require(join(out, 'page-script.js')).MAP_CHANNEL,
  };
}

const { buildMapHtml, commandScript, MAP_CHANNEL } = loadMapModules();

/* ---------- fixtures ---------- */

const COLORS = {
  mosque: '#0E6B5C',
  prayerRoom: '#1D6FA5',
  community: '#B45309',
  mine: '#7C3AED',
  user: '#2563EB',
  selection: '#14231F',
  background: '#F6F5F0',
};
const DARK = { ...COLORS, mosque: '#2FA88E', selection: '#EAF2EF', background: '#0D1412' };
const CENTER = { lat: 45.5019, lng: -73.5674 };
const TILES = {
  urlTemplate: 'https://tiles.test/{z}/{x}/{y}.png',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  maxZoom: 19,
};
const XSS_LABEL =
  '<img src=x onerror="window.__pwned=1">"\'</script><script>window.__pwned=1</script>';
const MARKERS = [
  { id: 'osm:node/1', lat: 45.5032, lng: -73.5702, kind: 'mosque', label: 'Mosquée du Centre' },
  {
    id: 'osm:node/2',
    lat: 45.4995,
    lng: -73.5631,
    kind: 'prayer_room',
    label: 'Salle de recueillement',
  },
  { id: 'c:3', lat: 45.5051, lng: -73.5625, kind: 'community', label: XSS_LABEL },
  { id: 'd:4', lat: 45.4989, lng: -73.5718, kind: 'mine', label: 'Mon lieu' },
];

function html(overrides = {}) {
  return buildMapHtml({
    initialCenter: CENTER,
    initialZoom: 15,
    tiles: TILES,
    colorScheme: 'light',
    colors: COLORS,
    interactive: true,
    pickMode: false,
    lang: 'fr',
    ...overrides,
  });
}

/** A fake street-map tile, so screenshots look like a map and requests can be inspected. */
function tileSvg(url) {
  const [, z, x, y] = /\/(\d+)\/(\d+)\/(\d+)\.png/.exec(url) ?? [];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
    <rect width="256" height="256" fill="#EAE6DC"/>
    <path d="M0 64H256M0 192H256M64 0V256M192 0V256" stroke="#fff" stroke-width="10"/>
    <path d="M0 128H256M128 0V256" stroke="#F7D488" stroke-width="14"/>
    <rect x="76" y="76" width="40" height="40" fill="#CDE6C5"/>
    <text x="8" y="250" font-size="10" fill="#9A958A" font-family="sans-serif">${z}/${x}/${y}</text>
  </svg>`;
}

/* ---------- tiny test runner ---------- */

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ok    ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(`  FAIL  ${name}\n        ${String(error?.message ?? error).split('\n')[0]}`);
  }
}
function expect(condition, message) {
  if (!condition) throw new Error(message);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const shotsDir = process.argv.includes('--screenshots')
  ? process.argv[process.argv.indexOf('--screenshots') + 1]
  : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });
const shot = async (page, name) => {
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${name}.png`) });
};

/* ---------- harnesses ---------- */

async function newContext(browser, tileLog, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 700 },
    deviceScaleFactor: 2,
    hasTouch: false,
    ...options,
  });
  await context.route('https://tiles.test/**', (route) => {
    tileLog.push({
      url: route.request().url(),
      referer: route.request().headers().referer ?? null,
    });
    if (tileLog.failing) return route.abort();
    return route.fulfill({ contentType: 'image/svg+xml', body: tileSvg(route.request().url()) });
  });
  // Anything else leaving the page is a bug: record it and block it.
  await context.route(
    (url) => !['tiles.test', 'app.test'].includes(url.hostname) && url.protocol.startsWith('http'),
    (route) => {
      tileLog.unexpected = [...(tileLog.unexpected ?? []), route.request().url()];
      return route.abort();
    },
  );
  return context;
}

/** The map as the web app shows it: srcdoc iframe + postMessage. */
async function openWeb(browser, mapHtml, tileLog, contextOptions) {
  const context = await newContext(browser, tileLog, contextOptions);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await context.route('https://app.test/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><body style="margin:0"><script>
        window.__events = [];
        window.addEventListener('message', function (e) {
          var frame = document.querySelector('iframe');
          if (!frame || e.source !== frame.contentWindow) return;
          if (e.data && e.data.channel === ${JSON.stringify(MAP_CHANNEL)}) window.__events.push(e.data.event);
        });
        window.__send = function (command) {
          document.querySelector('iframe').contentWindow.postMessage({ channel: ${JSON.stringify(MAP_CHANNEL)}, command: command }, window.location.origin);
        };
      </script></body></html>`,
    }),
  );
  await page.goto('https://app.test/');
  await page.evaluate((srcdoc) => {
    const frame = document.createElement('iframe');
    frame.setAttribute(
      'sandbox',
      'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox',
    );
    frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    frame.style.cssText = 'border:0;width:100vw;height:100vh;display:block';
    frame.srcdoc = srcdoc;
    document.body.appendChild(frame);
  }, mapHtml);
  const api = {
    page,
    errors,
    context,
    frame: () => page.frames().find((frame) => frame !== page.mainFrame()),
    send: (command) => page.evaluate((c) => window.__send(c), command),
    events: () => page.evaluate(() => window.__events.slice()),
    clearEvents: () => page.evaluate(() => void (window.__events.length = 0)),
  };
  await waitFor(api, (events) => events.some((event) => event.type === 'ready'), 'ready');
  return api;
}

/** The map as the native apps show it: top-level page + ReactNativeWebView bridge. */
async function openNative(browser, mapHtml, tileLog, contextOptions) {
  const context = await newContext(browser, tileLog, contextOptions);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.addInitScript(() => {
    window.__events = [];
    window.ReactNativeWebView = { postMessage: (data) => window.__events.push(JSON.parse(data)) };
  });
  await context.route('https://app.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: mapHtml }),
  );
  await page.goto('https://app.test/');
  const api = {
    page,
    errors,
    context,
    frame: () => page.mainFrame(),
    send: (command) => page.evaluate(commandScript(command)),
    events: () => page.evaluate(() => window.__events.slice()),
    clearEvents: () => page.evaluate(() => void (window.__events.length = 0)),
  };
  await waitFor(api, (events) => events.some((event) => event.type === 'ready'), 'ready');
  return api;
}

async function waitFor(api, predicate, what, timeout = 5000) {
  const started = Date.now();
  for (;;) {
    const events = await api.events();
    if (predicate(events)) return events;
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(40);
  }
}
const lastRegion = (events) =>
  [...events].reverse().find((event) => event.type === 'regionChange')?.region;
const count = (api, selector) => api.frame().locator(selector).count();

/** How an iPhone's in-app web view names itself: an iPhone, but not "Safari". */
const IPHONE_WEBVIEW =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 OuPrier/1.0.0';
const ANDROID_WEBVIEW =
  'Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 OuPrier/1.0.0';

/** Puts one finger on the page; the returned function lifts it. */
async function fingerDown(api, at) {
  const client = await api.context.newCDPSession(api.page);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  return {
    slideTo: async (to) => {
      for (let step = 1; step <= 8; step += 1) {
        await sleep(16);
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            { x: at.x + ((to.x - at.x) * step) / 8, y: at.y + ((to.y - at.y) * step) / 8 },
          ],
        });
      }
    },
    lift: async () => {
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await client.detach();
    },
  };
}
/** One finger: down, optionally slid, held for a while, then lifted. */
async function finger(api, from, holdMs, to) {
  const touch = await fingerDown(api, from);
  if (to) await touch.slideTo(to);
  await sleep(holdMs);
  await touch.lift();
}

/** Records every "context menu" event the page receives, and whether Leaflet made it up. */
const watchContextMenu = (api) =>
  api.frame().evaluate(() => {
    window.__menus = [];
    if (window.__menusWatched) return;
    window.__menusWatched = true;
    window.addEventListener(
      'contextmenu',
      (event) => window.__menus.push(event._simulated ? 'simulated' : 'system'),
      true,
    );
  });
const menusSeen = (api) => api.frame().evaluate(() => window.__menus.slice());
/**
 * What a phone's system does when it notices a long press itself: it sends the page a
 * "context menu" event. (Headless Chromium does not do it for emulated fingers.)
 */
const systemLongPress = (api, at) =>
  api.frame().evaluate(({ x, y }) => {
    document
      .elementFromPoint(x, y)
      .dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
      );
  }, at);
const longPresses = async (api) =>
  (await api.events()).filter((event) => event.type === 'longPress');

/* ---------- scenarios shared by both transports ---------- */

async function commonScenarios(label, api, tileLog) {
  await check(`${label}: ready, then a first region around the start position`, async () => {
    const events = await waitFor(
      api,
      (list) => list.some((event) => event.type === 'regionChange'),
      'regionChange',
    );
    expect(events[0].type === 'ready', 'ready must come first');
    const region = lastRegion(events);
    expect(
      Math.abs(region.center.lat - CENTER.lat) < 0.001 &&
        Math.abs(region.center.lng - CENTER.lng) < 0.001,
      'centre',
    );
    expect(region.zoom === 15, `zoom ${region.zoom}`);
    expect(
      region.bounds.south < CENTER.lat && region.bounds.north > CENTER.lat,
      'bounds contain the centre',
    );
  });

  await check(
    `${label}: tiles are requested with a referrer, and nothing else leaves the page`,
    async () => {
      await waitFor(api, () => tileLog.length > 0, 'tile requests');
      expect(
        tileLog.every((tile) => tile.referer === 'https://app.test/'),
        `referers: ${[...new Set(tileLog.map((t) => t.referer))]}`,
      );
      expect(!tileLog.unexpected, `unexpected requests: ${tileLog.unexpected}`);
    },
  );

  await check(`${label}: setMarkers draws one pin per place`, async () => {
    await api.send({ type: 'setMarkers', markers: MARKERS });
    await api.frame().locator('.pm').first().waitFor();
    expect((await count(api, '.pm')) === 4, `pins: ${await count(api, '.pm')}`);
  });

  await check(`${label}: a hostile place name is inert text`, async () => {
    const title = await api.frame().locator('.pm').nth(2).getAttribute('title');
    expect(title === XSS_LABEL.slice(0, 120), `title was ${title}`);
    expect(
      (await api.frame().evaluate(() => window.__pwned)) === undefined,
      'script executed in the map',
    );
    expect(
      (await api.page.evaluate(() => window.__pwned)) === undefined,
      'script executed in the app',
    );
    expect((await count(api, '#map img[src="x"]')) === 0, 'an <img> was injected');
  });

  await check(
    `${label}: tapping a pin reports its id, tapping the background reports a position`,
    async () => {
      await api.clearEvents();
      await api.frame().locator('.pm[title="Mosquée du Centre"]').click();
      const events = await waitFor(
        api,
        (list) => list.some((event) => event.type === 'markerPress'),
        'markerPress',
      );
      expect(events.find((event) => event.type === 'markerPress').id === 'osm:node/1', 'wrong id');
      expect(
        !events.some((event) => event.type === 'mapPress'),
        'a pin tap must not count as a map tap',
      );

      await api.clearEvents();
      await api
        .frame()
        .locator('#map')
        .click({ position: { x: 30, y: 300 } });
      const after = await waitFor(
        api,
        (list) => list.some((event) => event.type === 'mapPress'),
        'mapPress',
      );
      const press = after.find((event) => event.type === 'mapPress');
      expect(Math.abs(press.position.lat - CENTER.lat) < 0.02, 'position');
    },
  );

  await check(`${label}: a long press (context menu) reports a position`, async () => {
    await api.clearEvents();
    await api
      .frame()
      .locator('#map')
      .click({ button: 'right', position: { x: 60, y: 200 } });
    await waitFor(api, (list) => list.some((event) => event.type === 'longPress'), 'longPress');
  });

  await check(
    `${label}: setSelected highlights exactly one pin and moves the highlight`,
    async () => {
      await api.send({ type: 'setSelected', id: 'osm:node/2' });
      await api.frame().locator('.pm-selected').waitFor();
      expect(
        (await api.frame().locator('.pm-selected').getAttribute('title')) ===
          'Salle de recueillement',
        'wrong pin',
      );
      await api.send({ type: 'setSelected', id: 'd:4' });
      await api.frame().locator('.pm-selected[title="Mon lieu"]').waitFor();
      expect((await count(api, '.pm-selected')) === 1, 'more than one selected');
      expect((await count(api, '.pm')) === 4, 'a pin was lost while changing the selection');
      await api.send({ type: 'setSelected', id: null });
      await api.frame().locator('.pm-selected').waitFor({ state: 'detached' });
      expect((await count(api, '.pm')) === 4, 'a pin was lost while clearing the selection');
    },
  );

  await check(`${label}: setMarkers only touches what changed`, async () => {
    await api.frame().evaluate(() => {
      document.querySelector('.pm[title="Mosquée du Centre"]').dataset.keep = '1';
    });
    // Same list again: nothing may be rebuilt.
    await api.send({ type: 'setMarkers', markers: MARKERS });
    await sleep(150);
    expect((await count(api, '.pm[data-keep="1"]')) === 1, 'an identical list re-created a pin');

    // Removing a place leaves the others untouched.
    await api.send({
      type: 'setMarkers',
      markers: MARKERS.filter((marker) => marker.id !== 'c:3'),
    });
    await sleep(150);
    expect((await count(api, '.pm')) === 3, `pins after removal: ${await count(api, '.pm')}`);
    expect(
      (await count(api, '.pm[data-keep="1"]')) === 1,
      'removing a place re-created another pin',
    );

    // One place moves and one appears: the result is right. (The clustering plugin itself may
    // rebuild the neighbours of an added place, so identity is not asserted here.)
    const moved = MARKERS.filter((marker) => marker.id !== 'c:3').map((marker) =>
      marker.id === 'd:4' ? { ...marker, lat: marker.lat - 0.0015 } : marker,
    );
    await api.send({
      type: 'setMarkers',
      markers: [
        ...moved,
        { id: 'c:9', lat: 45.5075, lng: -73.5745, kind: 'community', label: 'Nouveau' },
      ],
    });
    await sleep(150);
    expect((await count(api, '.pm')) === 4, `pins: ${await count(api, '.pm')}`);
    for (const title of ['Mosquée du Centre', 'Salle de recueillement', 'Mon lieu', 'Nouveau']) {
      expect((await count(api, `.pm[title="${title}"]`)) === 1, `missing or duplicated: ${title}`);
    }
    await api.send({ type: 'setMarkers', markers: MARKERS });
    await sleep(150);
    expect((await count(api, '.pm')) === 4, `pins after restoring: ${await count(api, '.pm')}`);
  });

  await check(`${label}: the user position is drawn, moved and removed`, async () => {
    await api.send({
      type: 'setUserLocation',
      location: { lat: 45.5012, lng: -73.5669, accuracy: 35 },
    });
    await api.frame().locator('.pu-dot').waitFor();
    expect(
      (await count(api, 'path.leaflet-interactive, .leaflet-overlay-pane path')) >= 1,
      'accuracy circle',
    );
    await api.send({ type: 'setUserLocation', location: { lat: 45.5015, lng: -73.567 } });
    await sleep(100);
    expect((await count(api, '.pu-dot')) === 1, 'dot duplicated');
    expect(
      (await count(api, '.leaflet-overlay-pane path')) === 0,
      'circle must go when accuracy is unknown',
    );
    await api.send({ type: 'setUserLocation', location: null });
    await api.frame().locator('.pu-dot').waitFor({ state: 'detached' });
    await api.send({
      type: 'setUserLocation',
      location: { lat: 45.5012, lng: -73.5669, accuracy: 35 },
    });
  });

  await check(`${label}: flyTo and fitBounds move the map`, async () => {
    await api.clearEvents();
    await api.send({ type: 'flyTo', center: { lat: 45.52, lng: -73.6 }, zoom: 16 });
    const events = await waitFor(
      api,
      (list) => {
        const region = lastRegion(list);
        return region && Math.abs(region.center.lat - 45.52) < 0.001 && region.zoom === 16;
      },
      'flyTo region',
    );
    expect(lastRegion(events).zoom === 16, 'zoom');

    await api.clearEvents();
    const target = { south: 45.49, north: 45.51, west: -73.58, east: -73.55 };
    await api.send({ type: 'fitBounds', bounds: target, paddingPx: 20 });
    await waitFor(
      api,
      (list) => {
        const region = lastRegion(list);
        return (
          region &&
          region.bounds.south <= target.south &&
          region.bounds.north >= target.north &&
          region.bounds.west <= target.west &&
          region.bounds.east >= target.east
        );
      },
      'fitBounds region',
    );
    await api.send({ type: 'flyTo', center: CENTER, zoom: 15 });
    await waitFor(api, (list) => lastRegion(list)?.zoom === 15, 'back home');
  });

  await check(`${label}: setView jumps to a saved view at once`, async () => {
    await api.clearEvents();
    const started = Date.now();
    await api.send({ type: 'setView', center: { lat: 48.8566, lng: 2.3522 }, zoom: 13.5 });
    const events = await waitFor(
      api,
      (list) => {
        const region = lastRegion(list);
        return region && Math.abs(region.center.lat - 48.8566) < 0.0005 && region.zoom === 13.5;
      },
      'setView region',
    );
    const region = lastRegion(events);
    expect(Math.abs(region.center.lng - 2.3522) < 0.0005, `lng ${region.center.lng}`);
    // No animation: the report comes as soon as the map's own short delay allows.
    expect(Date.now() - started < 600, `took ${Date.now() - started} ms`);
    // A zoom outside what the tiles offer is brought back inside.
    await api.clearEvents();
    await api.send({ type: 'setView', center: CENTER, zoom: 99 });
    await waitFor(api, (list) => lastRegion(list)?.zoom === 19, 'clamped zoom');
    await api.clearEvents();
    await api.send({ type: 'setView', center: CENTER, zoom: 15 });
    await waitFor(api, (list) => lastRegion(list)?.zoom === 15, 'back home');
  });

  await check(`${label}: pick mode shows the centre pin and hides the places`, async () => {
    await api.send({ type: 'setPickMode', enabled: true });
    await api.frame().locator('#pick').waitFor({ state: 'visible' });
    expect((await count(api, '.pm')) === 0, 'places must be hidden while picking');
    const box = await api.frame().locator('#pick').boundingBox();
    const view = api.page.viewportSize();
    expect(Math.abs(box.x + box.width / 2 - view.width / 2) <= 1, 'pin not centred horizontally');
    expect(Math.abs(box.y + box.height - 2 - view.height / 2) <= 2, 'pin tip not on the centre');
    await shot(api.page, `${label}-pick`);
    await api.send({ type: 'setPickMode', enabled: false });
    await api.frame().locator('.pm').first().waitFor();
    expect((await count(api, '.pm')) === 4, 'places must come back');
  });

  await check(`${label}: the centre pin lifts while the map moves and settles after`, async () => {
    await api.send({ type: 'setPickMode', enabled: true });
    await api.frame().locator('#pick').waitFor({ state: 'visible' });
    const pin = () =>
      api.frame().evaluate(() => {
        const element = document.getElementById('pick');
        const shadow = element.querySelector('.pick-shadow');
        return {
          lifted: element.classList.contains('lifted'),
          // The vertical offset of the pin drawing (0 when it rests).
          y: new DOMMatrix(getComputedStyle(element.querySelector('svg')).transform).m42,
          shadow: shadow ? Number(getComputedStyle(shadow).opacity) : null,
        };
      });
    const view = api.page.viewportSize();
    const from = { x: view.width / 2, y: view.height / 2 + 120 };
    await api.page.mouse.move(from.x, from.y);
    await api.page.mouse.down();
    await api.page.mouse.move(from.x + 90, from.y + 40, { steps: 6 });
    await sleep(260);
    const moving = await pin();
    expect(moving.lifted && moving.y <= -8, `while moving: ${JSON.stringify(moving)}`);
    expect(moving.shadow > 0.9, `no shadow under the lifted pin: ${moving.shadow}`);
    await api.page.mouse.up();
    await sleep(700);
    const resting = await pin();
    expect(!resting.lifted && Math.abs(resting.y) < 0.5, `after: ${JSON.stringify(resting)}`);
    expect(resting.shadow < 0.05, `shadow left behind: ${resting.shadow}`);
    await api.send({ type: 'setPickMode', enabled: false });
    await api.send({ type: 'setView', center: CENTER, zoom: 15 });
    await waitFor(api, (list) => lastRegion(list)?.zoom === 15, 'back home');
  });

  await check(`${label}: malformed commands are ignored without breaking the page`, async () => {
    await sleep(300);
    await api.clearEvents();
    for (const bad of [
      null,
      42,
      'x',
      {},
      { type: 'nope' },
      { type: 'setMarkers', markers: 'x' },
      {
        type: 'setMarkers',
        markers: [
          null,
          { id: 5 },
          { id: 'a', lat: 'x', lng: 1, kind: 'mosque' },
          { id: 'b', lat: 1, lng: 1, kind: 'dragon' },
        ],
      },
      { type: 'flyTo', center: { lat: 999, lng: 0 } },
      { type: 'setView', center: { lat: 999, lng: 0 }, zoom: 12 },
      { type: 'setView', center: { lat: 10, lng: 10 } },
      { type: 'setView', center: { lat: 10, lng: 10 }, zoom: '12' },
      { type: 'fitBounds', bounds: { south: 'a' } },
      { type: 'setUserLocation', location: { lat: null } },
      {
        type: 'setTheme',
        colorScheme: 'x',
        colors: { mosque: 'red;background:url(https://evil.test/x)' },
      },
    ]) {
      await api.send(bad);
    }
    await sleep(300);
    expect(api.errors.length === 0, `page errors: ${api.errors.join(' | ')}`);
    expect(
      !(await api.events()).some((event) => event.type === 'regionChange'),
      'a malformed command moved the map',
    );
    // The last valid list is still what is shown, except the invalid entries of the bad list.
    await api.send({ type: 'setMarkers', markers: MARKERS });
    await api.send({ type: 'setTheme', colorScheme: 'light', colors: COLORS });
    await sleep(150);
    expect((await count(api, '.pm')) === 4, `pins: ${await count(api, '.pm')}`);
    expect(!tileLog.unexpected, `unexpected requests: ${tileLog.unexpected}`);
  });

  await check(`${label}: dark theme darkens the tiles and recolours the pins`, async () => {
    await shot(api.page, `${label}-light`);
    await api.send({ type: 'setTheme', colorScheme: 'dark', colors: DARK });
    await sleep(150);
    const state = await api.frame().evaluate(() => ({
      body: document.body.className,
      filter: getComputedStyle(document.querySelector('.leaflet-tile-pane')).filter,
      pin: document.querySelector('.pm[title="Mosquée du Centre"] path').getAttribute('fill'),
    }));
    expect(state.body === 'dark', 'body class');
    expect(state.filter.includes('invert'), `tile filter: ${state.filter}`);
    expect(state.pin === DARK.mosque, `pin colour ${state.pin}`);
    await shot(api.page, `${label}-dark`);
    await api.send({ type: 'setTheme', colorScheme: 'light', colors: COLORS });
  });

  await check(`${label}: a thousand places cluster quickly`, async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({
      id: `osm:node/${1000 + i}`,
      lat: CENTER.lat + ((i % 40) - 20) * 0.0015,
      lng: CENTER.lng + (Math.floor(i / 40) - 12) * 0.002,
      kind: i % 3 === 0 ? 'community' : 'mosque',
      label: `Lieu ${i}`,
    }));
    const started = Date.now();
    await api.send({ type: 'setMarkers', markers: many });
    await api.frame().locator('.pm, .pc').first().waitFor();
    const elapsed = Date.now() - started;
    expect(elapsed < 3000, `took ${elapsed} ms`);
    await api.clearEvents();
    await api.send({ type: 'flyTo', center: CENTER, zoom: 12 });
    await waitFor(api, (list) => lastRegion(list)?.zoom === 12, 'zoomed out');
    await sleep(400);
    const onScreen = (await count(api, '.pm')) + (await count(api, '.pc'));
    expect((await count(api, '.pc')) > 0, 'no cluster bubble when zoomed out');
    expect(onScreen > 0 && onScreen < 150, `elements on screen when zoomed out: ${onScreen}`);
    await shot(api.page, `${label}-clusters`);

    // A selected place hidden inside a cluster still gets its own visible pin.
    await api.send({ type: 'setSelected', id: 'osm:node/1500' });
    await api.frame().locator('.pm-selected[title="Lieu 500"]').waitFor();
    await api.send({ type: 'setSelected', id: null });
    await api.send({ type: 'setMarkers', markers: MARKERS });
    await api.clearEvents();
    await api.send({ type: 'flyTo', center: CENTER, zoom: 15 });
    await waitFor(api, (list) => lastRegion(list)?.zoom === 15, 'zoomed back in');
    await sleep(300);
    expect((await count(api, '.pm')) === 4, `pins after reset: ${await count(api, '.pm')}`);
  });

  await check(`${label}: attribution is visible and its links leave the map`, async () => {
    const link = api
      .frame()
      .locator('.leaflet-control-attribution a', { hasText: 'OpenStreetMap' });
    expect(await link.isVisible(), 'attribution hidden');
    const box = await api.frame().locator('.leaflet-control-attribution').boundingBox();
    const view = api.page.viewportSize();
    expect(
      box.x + box.width <= view.width + 1 && box.y + box.height <= view.height + 1,
      'attribution cut off',
    );
  });

  await check(
    `${label}: with a bottom inset, flyTo and fitBounds aim at the uncovered part and the attribution sits above it`,
    async () => {
      const view = api.page.viewportSize();
      const INSET = 300;
      const attributionBottom = async () => {
        const box = await api.frame().locator('.leaflet-control-attribution').boundingBox();
        return box.y + box.height;
      };
      await api.send({ type: 'setBottomInset', px: INSET });
      await sleep(450); // the controls slide up in 300 ms
      expect(
        await api
          .frame()
          .locator('.leaflet-control-attribution a', { hasText: 'OpenStreetMap' })
          .isVisible(),
        'attribution hidden',
      );
      const lifted = await attributionBottom();
      expect(
        Math.abs(lifted - (view.height - INSET)) <= 1,
        `attribution ends at ${lifted}, the covered part starts at ${view.height - INSET}`,
      );

      // flyTo: the target in the middle of what is left visible.
      const target = MARKERS[0];
      await api.clearEvents();
      await api.send({ type: 'flyTo', center: { lat: target.lat, lng: target.lng }, zoom: 16 });
      const events = await waitFor(
        api,
        (list) => lastRegion(list)?.zoom === 16,
        'flyTo region with an inset',
      );
      await sleep(150);
      const pin = await api.frame().locator(`.pm[title="${target.label}"]`).boundingBox();
      const tip = { x: pin.x + 22, y: pin.y + 46 };
      expect(
        Math.abs(tip.x - view.width / 2) <= 2 && Math.abs(tip.y - (view.height - INSET) / 2) <= 2,
        `target drawn at ${Math.round(tip.x)},${Math.round(tip.y)}, expected ${view.width / 2},${(view.height - INSET) / 2}`,
      );
      // What the app is told is still the whole map: its centre is south of the target.
      const region = lastRegion(events);
      expect(region.center.lat < target.lat - 0.0005, `region centre ${region.center.lat}`);
      expect(
        target.lat - region.bounds.south > region.bounds.north - target.lat,
        'the reported bounds leave out the covered part',
      );

      // fitBounds: every place lands above the covered part.
      await api.clearEvents();
      const lats = MARKERS.map((marker) => marker.lat);
      const lngs = MARKERS.map((marker) => marker.lng);
      await api.send({
        type: 'fitBounds',
        bounds: {
          south: Math.min(...lats),
          north: Math.max(...lats),
          west: Math.min(...lngs),
          east: Math.max(...lngs),
        },
        paddingPx: 20,
      });
      await waitFor(api, (list) => list.some((event) => event.type === 'regionChange'), 'fit');
      await sleep(400);
      for (const box of await Promise.all(
        (await api.frame().locator('.pm').all()).map((pinElement) => pinElement.boundingBox()),
      )) {
        const y = box.y + 46;
        expect(y <= view.height - INSET - 18 && y >= 18, `a place is drawn at y=${Math.round(y)}`);
      }

      // Values that make no sense are ignored.
      for (const bad of ['x', -5, null, {}, [12]]) {
        await api.send({ type: 'setBottomInset', px: bad });
      }
      await sleep(400);
      expect(Math.abs((await attributionBottom()) - lifted) <= 1, 'a bad inset moved the controls');

      await api.send({ type: 'setBottomInset', px: 0 });
      await sleep(450);
      expect(
        Math.abs((await attributionBottom()) - view.height) <= 1,
        'the attribution did not go back down',
      );
      await api.clearEvents();
      await api.send({ type: 'flyTo', center: CENTER, zoom: 15 });
      await waitFor(api, (list) => lastRegion(list)?.zoom === 15, 'back home');
      const home = lastRegion(await api.events());
      expect(Math.abs(home.center.lat - CENTER.lat) < 0.0002, 'without an inset, flyTo centres');
      expect(api.errors.length === 0, `page errors: ${api.errors.join(' | ')}`);
    },
  );

  await check(`${label}: setInteractive(false) freezes the map`, async () => {
    await api.send({ type: 'setInteractive', enabled: false });
    await api.clearEvents();
    await api.page.mouse.move(200, 300);
    await api.page.mouse.down();
    await api.page.mouse.move(120, 220, { steps: 6 });
    await api.page.mouse.up();
    await sleep(400);
    expect(!(await api.events()).some((event) => event.type === 'regionChange'), 'the map moved');
    await api.send({ type: 'setInteractive', enabled: true });
    await api.page.mouse.move(200, 300);
    await api.page.mouse.down();
    await api.page.mouse.move(120, 220, { steps: 6 });
    await api.page.mouse.up();
    await waitFor(
      api,
      (list) => list.some((event) => event.type === 'regionChange'),
      'regionChange after re-enabling',
    );
  });

  await check(`${label}: no script error during the whole session`, async () => {
    expect(api.errors.length === 0, api.errors.join(' | '));
  });
}

/* ---------- run ---------- */

const browser = await chromium.launch();
try {
  console.log('web (iframe)');
  const webTiles = [];
  const web = await openWeb(browser, html(), webTiles);
  await commonScenarios('web', web, webTiles);
  await web.context.close();

  console.log('native (WebView bridge)');
  const nativeTiles = [];
  const native = await openNative(browser, html(), nativeTiles);
  await commonScenarios('native', native, nativeTiles);
  await native.context.close();

  console.log('start-up options and failures');
  await check('starts in pick mode and dark when asked', async () => {
    const tiles = [];
    const api = await openWeb(
      browser,
      html({ pickMode: true, colorScheme: 'dark', colors: DARK }),
      tiles,
    );
    await api.frame().locator('#pick').waitFor({ state: 'visible' });
    expect((await api.frame().evaluate(() => document.body.className)) === 'dark', 'not dark');
    await api.context.close();
  });

  await check('a start-up value cannot break out of the page', async () => {
    const hostile = '</script><script>window.__pwned=1</script>';
    const tiles = [];
    const api = await openWeb(
      browser,
      html({
        tiles: {
          ...TILES,
          attribution: hostile,
          urlTemplate: 'https://tiles.test/{z}/{x}/{y}.png',
        },
        lang: hostile,
      }),
      tiles,
    );
    expect(
      (await api.frame().evaluate(() => window.__pwned)) === undefined,
      'config escaped its script element',
    );
    expect(
      (await api.frame().evaluate(() => document.documentElement.lang)) === 'fr',
      'lang attribute',
    );
    await api.context.close();
  });

  await check('the page may only load images from the tile server', async () => {
    const tiles = [];
    const api = await openWeb(browser, html(), tiles);
    const blocked = await api.frame().evaluate(
      () =>
        new Promise((resolve) => {
          document.addEventListener(
            'securitypolicyviolation',
            (event) => resolve(event.violatedDirective),
            { once: true },
          );
          const image = new Image();
          image.onload = () => resolve('loaded');
          image.src = 'https://elsewhere.test/pixel.png';
          setTimeout(() => resolve('nothing happened'), 1500);
        }),
    );
    expect(String(blocked).startsWith('img-src'), `outcome: ${blocked}`);
    expect(!tiles.unexpected, `a request left the page: ${tiles.unexpected}`);
    await api.context.close();
  });

  await check('reports a tile failure once when the base map cannot load', async () => {
    const tiles = [];
    tiles.failing = true;
    const api = await openWeb(browser, html(), tiles);
    await waitFor(
      api,
      (list) => list.some((event) => event.type === 'error' && event.message === 'tiles'),
      'tile error',
    );
    await sleep(300);
    expect(
      (await api.events()).filter((event) => event.type === 'error').length === 1,
      'reported more than once',
    );
    await api.context.close();
  });

  await check('with reduced motion the centre pin stays still while the map moves', async () => {
    const tiles = [];
    const api = await openWeb(browser, html({ pickMode: true }), tiles, {
      reducedMotion: 'reduce',
    });
    await api.frame().locator('#pick').waitFor({ state: 'visible' });
    const view = api.page.viewportSize();
    await api.page.mouse.move(view.width / 2, view.height / 2 + 120);
    await api.page.mouse.down();
    await api.page.mouse.move(view.width / 2 + 90, view.height / 2 + 160, { steps: 6 });
    await sleep(260);
    const moving = await api.frame().evaluate(() => ({
      lifted: document.getElementById('pick').classList.contains('lifted'),
      y: new DOMMatrix(getComputedStyle(document.querySelector('#pick svg')).transform).m42,
    }));
    await api.page.mouse.up();
    expect(!moving.lifted && moving.y === 0, `the pin moved: ${JSON.stringify(moving)}`);
    await api.context.close();
  });

  await check('respects reduced motion', async () => {
    const tiles = [];
    const api = await openWeb(browser, html(), tiles, { reducedMotion: 'reduce' });
    await api.send({ type: 'setUserLocation', location: CENTER });
    await api.frame().locator('.pu-pulse').waitFor();
    const animation = await api
      .frame()
      .evaluate(() => getComputedStyle(document.querySelector('.pu-pulse')).animationName);
    expect(animation === 'none', `animation: ${animation}`);
    await api.context.close();
  });

  await check(
    'the selected pin grows with a spring-like animation, none with reduced motion',
    async () => {
      for (const reducedMotion of ['no-preference', 'reduce']) {
        const api = await openWeb(browser, html(), [], { reducedMotion });
        await api.send({ type: 'setMarkers', markers: MARKERS });
        await api.frame().locator('.pm').first().waitFor();
        await api.send({ type: 'setSelected', id: 'osm:node/1' });
        await api.frame().locator('.pm-selected').waitFor();
        const animation = await api
          .frame()
          .evaluate(
            () => getComputedStyle(document.querySelector('.pm-selected svg')).animationName,
          );
        expect(
          reducedMotion === 'reduce' ? animation === 'none' : animation === 'pm-grow',
          `${reducedMotion}: animation ${animation}`,
        );
        await sleep(500);
        const transform = await api
          .frame()
          .evaluate(() => getComputedStyle(document.querySelector('.pm-selected svg')).transform);
        expect(/^matrix\(1\.22,/.test(transform), `${reducedMotion}: final transform ${transform}`);
        await api.context.close();
      }
    },
  );

  console.log('fingers');
  const PRESS = { x: 120, y: 260 };
  for (const [device, userAgent] of [
    ['iPhone', IPHONE_WEBVIEW],
    ['Android', ANDROID_WEBVIEW],
  ]) {
    const api = await openNative(browser, html(), [], {
      hasTouch: true,
      isMobile: true,
      userAgent,
    });
    await waitFor(api, (list) => list.some((event) => event.type === 'regionChange'), 'region');
    await watchContextMenu(api);

    await check(`${device}: a short tap is a tap, not a long press`, async () => {
      await api.clearEvents();
      await finger(api, PRESS, 60);
      const events = await waitFor(
        api,
        (list) => list.some((event) => event.type === 'mapPress'),
        'mapPress',
      );
      await sleep(900);
      expect(events.filter((event) => event.type === 'mapPress').length === 1, 'tap count');
      expect((await longPresses(api)).length === 0, 'a tap was reported as a long press');
    });

    await check(`${device}: sliding the finger moves the map and is not a long press`, async () => {
      await api.clearEvents();
      await finger(api, { x: 200, y: 400 }, 900, { x: 120, y: 300 });
      await waitFor(api, (list) => list.some((event) => event.type === 'regionChange'), 'move');
      await sleep(900);
      expect((await longPresses(api)).length === 0, 'a drag was reported as a long press');
      await api.send({ type: 'setView', center: CENTER, zoom: 15 });
      await sleep(300);
    });

    if (device === 'iPhone') {
      // An iPhone never tells a page about a long press: only the map's own timer can notice
      // it. Leaflet starts that timer for Safari only, and an in-app web view is not "Safari".
      await check(
        'iPhone: a long press is noticed by the map itself, once, where the finger is',
        async () => {
          await watchContextMenu(api);
          await api.clearEvents();
          await finger(api, PRESS, 1100);
          await sleep(900);
          const menus = await menusSeen(api);
          expect(
            menus.length === 1 && menus[0] === 'simulated',
            `events seen: ${menus.join(', ') || 'none'}`,
          );
          const presses = await longPresses(api);
          expect(presses.length === 1, `long presses reported: ${presses.length}`);
          // The finger is left of and above the centre: west and north of it.
          expect(
            presses[0].position.lng < CENTER.lng &&
              presses[0].position.lat > CENTER.lat &&
              Math.abs(presses[0].position.lat - CENTER.lat) < 0.01,
            `position ${JSON.stringify(presses[0].position)}`,
          );
          expect(
            !(await api.events()).some((event) => event.type === 'mapPress'),
            'lifting the finger after a long press also counted as a tap',
          );
        },
      );

      await check(
        'iPhone: a system that also reports the press, even late, does not double it',
        async () => {
          await api.clearEvents();
          const touch = await fingerDown(api, PRESS);
          await sleep(1700);
          await systemLongPress(api, PRESS); // 1.7 s after the finger went down, still down
          await sleep(300);
          await touch.lift();
          await systemLongPress(api, PRESS); // "on release", as some systems do
          await sleep(300);
          expect((await longPresses(api)).length === 1, 'the same press was reported twice');
          // A right-click with a mouse a moment later is something else and still counts.
          await sleep(800);
          await systemLongPress(api, PRESS);
          await sleep(200);
          expect((await longPresses(api)).length === 2, 'a later right-click was swallowed');
        },
      );

      await check(
        'iPhone: a frozen map ignores long presses, a released one hears them again',
        async () => {
          await api.send({ type: 'setInteractive', enabled: false });
          await api.clearEvents();
          await finger(api, PRESS, 1100);
          await sleep(400);
          expect((await longPresses(api)).length === 0, 'a frozen map reported a long press');
          await api.send({ type: 'setInteractive', enabled: true });
          await api.clearEvents();
          await finger(api, PRESS, 1100);
          await sleep(900);
          expect((await longPresses(api)).length === 1, 'no long press after re-enabling');
        },
      );
    } else {
      // Android tells the page about a long press itself, so the map's own timer stays off
      // there (two reports of one press would open the "add a place" screen twice).
      await check("Android: the system's report of a long press is passed on, once", async () => {
        await watchContextMenu(api);
        await api.clearEvents();
        const touch = await fingerDown(api, PRESS);
        await sleep(500);
        await systemLongPress(api, PRESS);
        await sleep(900);
        await touch.lift();
        await sleep(300);
        const menus = await menusSeen(api);
        expect(!menus.includes('simulated'), `events seen: ${menus.join(', ')}`);
        expect((await longPresses(api)).length === 1, 'long press count');
      });

      await check(
        'Android: re-enabling the gestures does not start the made-up long press',
        async () => {
          await api.send({ type: 'setInteractive', enabled: false });
          await api.send({ type: 'setInteractive', enabled: true });
          await watchContextMenu(api);
          await api.clearEvents();
          await finger(api, PRESS, 1100);
          await sleep(900);
          const menus = await menusSeen(api);
          expect(menus.length === 0, `events seen: ${menus.join(', ')}`);
          expect((await longPresses(api)).length === 0, 'a long press was made up');
        },
      );
    }

    await check(`${device}: no script error with fingers`, async () => {
      expect(api.errors.length === 0, api.errors.join(' | '));
    });
    await api.context.close();
  }

  await check('shows zoom buttons only with a mouse', async () => {
    const tiles = [];
    const desktop = await openWeb(browser, html(), tiles);
    expect((await count(desktop, '.leaflet-control-zoom')) === 1, 'no zoom buttons on desktop');
    await desktop.context.close();
    const phone = await openWeb(browser, html(), [], { hasTouch: true, isMobile: true });
    expect((await count(phone, '.leaflet-control-zoom')) === 0, 'zoom buttons on a phone');
    await phone.context.close();
  });
} finally {
  await browser.close();
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
