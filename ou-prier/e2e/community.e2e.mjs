#!/usr/bin/env node
/**
 * The shared ("community") mode, end to end: several people, each in their own browser,
 * using the app against ONE database — adding places, confirming them, reporting them,
 * editing, deleting and erasing their data.
 *
 * The database is a real PostgreSQL with this project's migration applied, so every rule
 * (who may do what, daily limits, duplicates, hiding after reports) runs for real. Only the
 * HTTP layer Supabase puts in front of it is imitated (see supabase-emulator.mjs): this is
 * NOT a test against a Supabase project, which remains to be done before going live.
 *
 *   node e2e/community.e2e.mjs [--no-build] [--screenshots <dir>]
 *
 * The app is exported to `dist-community/` with the stand-in's address first (skipped with
 * --no-build, or when that export is newer than the sources).
 *
 * Requires Playwright with a Chromium build, and the PostgreSQL server binaries
 * (initdb, pg_ctl, psql — version 15 or later).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startSupabaseEmulator } from './supabase-emulator.mjs';
import { createRunner, serveBuild, sleep, tileSvg } from './support.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist-community');

const SUPABASE_URL = 'https://project.supabase.test';
const SUPABASE_KEY = 'sb_publishable_e2e_0123456789abcdef';

/* ---------- the app, exported in shared mode ---------- */

function newestChange(directory) {
  let newest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestChange(path) : statSync(path).mtimeMs);
  }
  return newest;
}

if (!process.argv.includes('--no-build')) {
  const index = join(dist, 'index.html');
  const sources = Math.max(
    newestChange(join(root, 'src')),
    statSync(join(root, 'app.json')).mtimeMs,
    statSync(join(root, 'package.json')).mtimeMs,
  );
  if (!existsSync(index) || statSync(index).mtimeMs < sources) {
    console.log('exporting the app in shared mode…');
    execFileSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', 'dist-community'], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'inherit'],
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL,
        EXPO_PUBLIC_SUPABASE_KEY: SUPABASE_KEY,
      },
    });
  }
}

const server = await serveBuild(dist);
const { origin } = server;
const emulator = await startSupabaseEmulator({ url: SUPABASE_URL, key: SUPABASE_KEY });

/* ---------- fixtures ---------- */

const HERE = { latitude: 45.5019, longitude: -73.5674, accuracy: 20 };
const OVERPASS = {
  // Fresh data (an hour old): this script runs on the real clock, and the app asks another
  // mirror when a mirror's data is more than 14 days old.
  osm3s: { timestamp_osm_base: new Date(Date.now() - 3_600_000).toISOString() },
  elements: [
    {
      type: 'node',
      id: 1,
      lat: 45.5046,
      lon: -73.5712,
      tags: { amenity: 'place_of_worship', religion: 'muslim', name: 'Mosquée du Centre-Ville' },
    },
  ],
};
const CORS = { 'access-control-allow-origin': '*' };

/** Places that were already in the shared database before anyone in this test arrived. */
const EARLIER = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
];
const CAFE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LIBRARY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
await emulator.exec(`
  insert into auth.users (id, is_anonymous) values ${EARLIER.map((id) => `('${id}', true)`).join(', ')};
  insert into public.places (id, created_by, name, category, lat, lng, notes, amenities, owner_consent) values
    ('${CAFE}', '${EARLIER[0]}', 'Café Médina', 'restaurant', 45.5030, -73.5700,
     'Coin calme au fond, demandez au comptoir.', '{ask_staff,wudu}', true),
    ('${LIBRARY}', '${EARLIER[0]}', 'Bibliothèque Atwater', 'library', 45.4990, -73.5650, null, '{quiet}', false);
  insert into public.place_confirmations (place_id, user_id) values
    ('${CAFE}', '${EARLIER[1]}'), ('${CAFE}', '${EARLIER[2]}');
`);

/* ---------- runner ---------- */

const { check, expect, summary } = createRunner();
const shotsDir = process.argv.includes('--screenshots')
  ? process.argv[process.argv.indexOf('--screenshots') + 1]
  : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const browser = await chromium.launch();
const people = [];
const unexpected = [];

/** One person with their own phone: separate storage, hence a separate (or no) account. */
async function arrive(name) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: shotsDir ? 2 : 1,
    locale: 'fr-CA',
    timezoneId: 'America/Toronto',
    geolocation: HERE,
    permissions: ['geolocation'],
  });
  await context.route(
    (url) =>
      url.protocol.startsWith('http') &&
      url.hostname !== 'localhost' &&
      !/openstreetmap\.org|overpass|photon\.komoot|project\.supabase\.test/.test(url.hostname),
    (route) => {
      unexpected.push(route.request().url());
      return route.abort();
    },
  );
  await context.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: tileSvg(route.request().url()) }),
  );
  await context.route(/https:\/\/(overpass\.private\.coffee|overpass-api\.de)\//, (route) =>
    route.fulfill({
      contentType: 'application/json',
      headers: CORS,
      body: JSON.stringify(OVERPASS),
    }),
  );
  await emulator.attach(context);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource|net::ERR/.test(message.text()))
      errors.push(message.text());
  });
  // The app asks for confirmation before deleting or erasing: this person always says yes.
  page.on('dialog', (dialog) => dialog.accept());

  const person = {
    name,
    page,
    errors,
    /** The account the stand-in created for this person, once they have one. */
    userId: null,
    id: (testId) => page.getByTestId(testId),
    row: (placeId) => page.getByTestId(`place-row-${placeId}`),
    text: async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim(),
    screen: async (testId) =>
      (await page.getByTestId(testId).innerText()).replace(/\s+/g, ' ').trim(),
    /** First launch: the introduction, then the map. */
    async start() {
      await page.goto(origin);
      await page.getByTestId('welcome-start').click();
      await page.getByTestId('map-screen').waitFor();
    },
    /** Opens the app again on the map, as after closing and reopening it. */
    async openMap() {
      await page.goto(origin);
      await page.getByTestId('map-screen').waitFor();
    },
    async openPlace(placeId) {
      await page.goto(`${origin}/place/${encodeURIComponent(placeId)}`);
    },
    /** Fills and sends the "add a place" form for a given position. */
    async addPlace({ lat, lng, name: placeName, category, acceptRules = false }) {
      await page.goto(`${origin}/add?lat=${lat}&lng=${lng}`);
      await page.getByTestId('confirm-position').click();
      await page.getByTestId('add-screen').waitFor();
      await page.getByTestId('field-name').fill(placeName);
      await page.getByTestId(`category-${category}`).click();
      if (acceptRules) await page.getByTestId('accept-rules').click();
      await page.getByTestId('submit-place').click();
    },
    async report(reason, comment) {
      await page.getByTestId('report-place').click();
      await page.getByTestId('report-screen').waitFor();
      await page.getByTestId(`reason-${reason}`).click();
      if (comment) await page.getByTestId('report-comment').fill(comment);
      await page.getByTestId('report-submit').click();
      await page.getByTestId('report-done').waitFor();
      await page.getByTestId('report-leave').click();
      await page.getByTestId('map-screen').waitFor();
    },
    shot: async (file) => {
      if (shotsDir) await page.screenshot({ path: join(shotsDir, `${file}.png`) });
    },
  };
  people.push(person);
  return person;
}

const shared = (uuid) => `c:${uuid}`;
const signUps = () => emulator.signUps().length;
const lastSignUp = () => emulator.signUps().at(-1)?.userId ?? null;
const place = async (uuid) =>
  (
    await emulator.sql(
      `select id, name, status, report_count, confirmations, created_by, lat, lng
       from public.places where id = :'id'::uuid`,
      { id: uuid },
    )
  )[0] ?? null;
const isGridAligned = (value) => Math.abs(value / 0.05 - Math.round(value / 0.05)) < 1e-6;

try {
  /* ====================================================================================== */
  console.log('reading, without an account');
  const amina = await arrive('Amina');

  await check('a visitor sees the shared places next to the OpenStreetMap ones', async () => {
    await amina.start();
    await amina.row(shared(CAFE)).waitFor();
    const row = await amina.text(amina.row(shared(CAFE)));
    expect(row.includes('Café Médina') && row.includes('Confirmé'), `row: ${row}`);
    await amina.row('osm:node/1').waitFor();
    await amina.row(shared(LIBRARY)).waitFor();
  });

  await check('reading creates no account and is done as an anonymous visitor', async () => {
    expect(signUps() === 0, `accounts created: ${signUps()}`);
    const calls = emulator.calls();
    expect(calls.length > 0, 'the shared database was never asked');
    expect(
      calls.every((call) => call.role === 'anon' && call.fn === 'places_in_bounds'),
      `calls: ${calls.map((call) => `${call.fn} as ${call.role}`).join(', ')}`,
    );
    expect(
      calls.every((call) => call.status === 200),
      'a read failed',
    );
  });

  await check('the area asked for is a coarse box, never the exact position', async () => {
    for (const { args } of emulator.calls('places_in_bounds')) {
      const { p_south: south, p_west: west, p_north: north, p_east: east } = args;
      expect(
        [south, west, north, east].every(isGridAligned),
        `box not on the grid: ${JSON.stringify(args)}`,
      );
      expect(
        south <= HERE.latitude && north >= HERE.latitude && north - south > 0.0499,
        `latitudes: ${south}..${north}`,
      );
      expect(
        west <= HERE.longitude && east >= HERE.longitude && east - west > 0.0499,
        `longitudes: ${west}..${east}`,
      );
    }
  });

  await check('a place shows what others said, and offers to confirm or report it', async () => {
    await amina.row(shared(CAFE)).click();
    await amina.id('place-screen').waitFor();
    const screen = await amina.screen('place-screen');
    expect(screen.includes('2 personnes ont prié ici'), 'confirmations');
    expect(screen.includes('Accord du responsable'), 'owner consent');
    expect(screen.includes('Coin calme au fond, demandez au comptoir.'), 'notes');
    expect(screen.includes('Ablutions possibles'), 'amenities');
    for (const action of ['prayed-here', 'report-place', 'owner-removal']) {
      expect(await amina.id(action).isVisible(), `${action} is not offered`);
    }
    expect((await amina.id('edit-place').count()) === 0, 'someone else may edit the place');
    expect((await amina.id('delete-place').count()) === 0, 'someone else may delete the place');
    expect(signUps() === 0, 'opening a place created an account');
    await amina.shot('community-place');
  });

  await check('"my places" is empty for a visitor, still without an account', async () => {
    await amina.page.goto(`${origin}/my-places`);
    await amina.page.getByText("Vous n'avez encore ajouté aucun lieu").waitFor();
    expect(signUps() === 0, 'listing my places created an account');
    expect(emulator.calls('my_places').length === 0, 'the server was asked on behalf of nobody');
  });

  /* ====================================================================================== */
  console.log('contributing');
  let atelier = null; // the place Amina adds first

  await check('nothing is sent until the contribution rules are accepted', async () => {
    await amina.openMap();
    await amina.id('add-place').click();
    await amina.id('position-picker').waitFor();
    // Move the pin away from where the phone is: the place is 150 m to the west.
    const box = await amina.id('pick-map').boundingBox();
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await amina.page.frameLocator('[data-testid="pick-map"] iframe').locator('#pick').waitFor();
    await amina.page.mouse.move(from.x, from.y);
    await amina.page.mouse.down();
    await amina.page.mouse.move(from.x + 180, from.y, { steps: 12 });
    await sleep(150);
    await amina.page.mouse.up();
    await sleep(600);
    await amina.id('confirm-position').click();
    await amina.id('add-screen').waitFor();
    await amina.id('field-name').fill('Atelier Couture Yasmine');
    await amina.id('category-shop').click();
    await amina.id('amenity-ask_staff').click();
    await amina.id('field-notes').fill('Demander à Yasmine, arrière-boutique.');
    await amina.id('submit-place').click();
    await amina.id('form-errors').waitFor();
    expect(
      (await amina.screen('add-screen')).includes('Acceptez la charte pour publier.'),
      'no word about the rules',
    );
    expect(signUps() === 0, 'an account was created before the rules were accepted');
    expect(emulator.calls('create_place').length === 0, 'the place was sent anyway');
  });

  await check('the first contribution creates one anonymous account, then the place', async () => {
    await amina.id('accept-rules').click();
    await amina.id('submit-place').click();
    await amina.id('place-screen').waitFor();
    amina.userId = lastSignUp();
    expect(signUps() === 1, `accounts created: ${signUps()}`);
    expect(
      JSON.stringify(emulator.signUps()[0].body) === '{"data":{},"gotrue_meta_security":{}}',
      `the sign-up carried something: ${JSON.stringify(emulator.signUps()[0].body)}`,
    );
    const sent = emulator.calls('create_place');
    expect(sent.length === 1 && sent[0].status === 200, 'create_place calls');
    expect(sent[0].role === 'authenticated' && sent[0].userId === amina.userId, 'caller');

    const screen = await amina.screen('place-screen');
    expect(screen.includes('Atelier Couture Yasmine'), 'name');
    expect(screen.includes('Nouveau · non vérifié'), 'trust label');
    expect(screen.includes('Vous avez ajouté ce lieu.'), 'authorship note');
    expect(await amina.id('edit-place').isVisible(), 'the author cannot edit');
    expect((await amina.id('prayed-here').count()) === 0, 'authors could confirm themselves');
    expect((await amina.id('report-place').count()) === 0, 'authors could report themselves');
    await amina.shot('community-new-place');

    const rows = await emulator.sql(
      `select id, created_by, lat, lng, notes, amenities from public.places where name = 'Atelier Couture Yasmine'`,
    );
    expect(rows.length === 1, `rows in the database: ${rows.length}`);
    atelier = rows[0];
    expect(atelier.created_by === amina.userId, 'author in the database');
    expect(atelier.notes === 'Demander à Yasmine, arrière-boutique.', 'notes');
    expect(JSON.stringify(atelier.amenities) === '["ask_staff"]', 'amenities');
    expect(
      Math.abs(atelier.lat - HERE.latitude) < 0.0005 && atelier.lng < HERE.longitude - 0.001,
      `the place is not where the pin was dragged: ${atelier.lat}, ${atelier.lng}`,
    );
  });

  await check('the same place cannot be added twice, and the app says why', async () => {
    await amina.addPlace({
      lat: atelier.lat,
      lng: atelier.lng,
      name: 'ATELIER couture  yasmine',
      category: 'shop',
    });
    await amina.id('submit-error').waitFor();
    expect(
      (await amina.screen('add-screen')).includes(
        'Ce lieu semble déjà figurer sur la carte, tout près.',
      ),
      'message',
    );
    expect(signUps() === 1, 'a second account was created for the same person');
  });

  /* ====================================================================================== */
  console.log('other people');
  const bilal = await arrive('Bilal');
  const chadi = await arrive('Chadi');

  await check(
    'someone else sees the new place, marked as unverified, and cannot edit it',
    async () => {
      await bilal.start();
      await bilal.row(shared(atelier.id)).waitFor();
      expect(
        (await bilal.text(bilal.row(shared(atelier.id)))).includes('Nouveau · non vérifié'),
        'trust label in the list',
      );
      await bilal.row(shared(atelier.id)).click();
      await bilal.id('place-screen').waitFor();
      const screen = await bilal.screen('place-screen');
      expect(screen.includes("Personne d'autre n'a encore confirmé ce lieu."), 'hint');
      expect(!screen.includes('Vous avez ajouté ce lieu.'), 'shown as mine to someone else');
      expect((await bilal.id('edit-place').count()) === 0, 'edit offered to someone else');
      expect(signUps() === 1, 'reading created an account');
    },
  );

  await check('"I prayed here" creates their account and counts once for everyone', async () => {
    await bilal.id('prayed-here').click();
    await bilal.page.getByText('Vous avez prié ici').waitFor();
    bilal.userId = lastSignUp();
    expect(signUps() === 2 && bilal.userId !== amina.userId, 'accounts');
    expect(
      (await bilal.text(bilal.id('confirmations'))).includes('1 personne a prié ici'),
      await bilal.text(bilal.id('confirmations')),
    );
    // Tapping again by mistake (after a reload) does not count twice.
    expect((await place(atelier.id)).confirmations === 1, 'count in the database');

    await amina.openPlace(shared(atelier.id));
    await amina.id('place-screen').waitFor();
    await amina.page.getByText('1 personne a prié ici').waitFor();
  });

  await check(
    '"I prayed here" stays confirmed after a reload, once the server said yes',
    async () => {
      await bilal.page.reload();
      await bilal.id('place-screen').waitFor();
      await bilal.page.getByText('Vous avez prié ici').waitFor();
      expect(
        (await bilal.id('prayed-here').getAttribute('aria-selected')) === 'true',
        'the button does not look confirmed',
      );
      expect((await place(atelier.id)).confirmations === 1, 'count in the database');
    },
  );

  await check('a second person confirming makes the place "confirmed"', async () => {
    await chadi.start();
    await chadi.row(shared(atelier.id)).click();
    await chadi.id('prayed-here').click();
    await chadi.page.getByText('Vous avez prié ici').waitFor();
    chadi.userId = lastSignUp();
    expect(signUps() === 3, `accounts: ${signUps()}`);
    const screen = await chadi.screen('place-screen');
    expect(screen.includes('Confirmé') && screen.includes('2 personnes ont prié ici'), screen);

    await bilal.openMap();
    await bilal.row(shared(atelier.id)).waitFor();
    expect(
      (await bilal.text(bilal.row(shared(atelier.id)))).includes('Confirmé'),
      'the list still says unverified',
    );
  });

  await check('a confirmation can be taken back', async () => {
    await chadi.id('prayed-here').click();
    await chadi.page.getByText("J'ai prié ici").waitFor();
    expect((await place(atelier.id)).confirmations === 1, 'count in the database');
    expect(
      (await chadi.screen('place-screen')).includes('Nouveau · non vérifié'),
      'trust label did not go back',
    );
  });

  await check("the author's identifier never leaves the database", async () => {
    const answers = emulator
      .calls()
      .filter((call) => call.response.includes(amina.userId) || /created_by/.test(call.response));
    expect(answers.length === 0, `leaked by: ${answers.map((call) => call.fn).join(', ')}`);
  });

  /* ====================================================================================== */
  console.log('reports');
  const dalia = await arrive('Dalia');

  await check('a reported place disappears at once for the person who reported it', async () => {
    await bilal.row(shared(atelier.id)).click();
    await bilal.id('place-screen').waitFor();
    await bilal.report('wrong_info', 'Fermé le vendredi midi.');
    await bilal.row(shared(CAFE)).waitFor();
    expect((await bilal.row(shared(atelier.id)).count()) === 0, 'still listed for the reporter');
    await bilal.openMap();
    await bilal.row(shared(CAFE)).waitFor();
    expect((await bilal.row(shared(atelier.id)).count()) === 0, 'back after reopening the app');
    expect(signUps() === 3, 'reporting created a second account for the same person');
  });

  await check('one or two reports do not hide it from the others', async () => {
    await chadi.openMap();
    await chadi.row(shared(atelier.id)).click();
    await chadi.id('place-screen').waitFor();
    await chadi.report('closed');
    const row = await place(atelier.id);
    expect(row.report_count === 2 && row.status === 'active', JSON.stringify(row));
    await dalia.start();
    await dalia.row(shared(atelier.id)).waitFor();
  });

  await check('the third report hides it from everyone', async () => {
    await dalia.row(shared(atelier.id)).click();
    await dalia.id('place-screen').waitFor();
    await dalia.report('spam');
    dalia.userId = lastSignUp();
    const row = await place(atelier.id);
    expect(row.report_count === 3 && row.status === 'hidden', JSON.stringify(row));

    const elias = await arrive('Elias');
    await elias.start();
    await elias.row(shared(CAFE)).waitFor();
    expect((await elias.row(shared(atelier.id)).count()) === 0, 'a newcomer still sees it');
    await elias.openPlace(shared(atelier.id));
    await elias.id('place-missing').waitFor();
  });

  await check('its author is told, and still finds it under "my places"', async () => {
    await amina.openMap();
    await amina.row(shared(CAFE)).waitFor();
    expect((await amina.row(shared(atelier.id)).count()) === 0, 'still on the author’s map');
    await amina.page.goto(`${origin}/my-places`);
    const mine = amina.id(`my-place-${shared(atelier.id)}`);
    await mine.waitFor();
    expect((await amina.text(mine)).includes('Masqué'), await amina.text(mine));
    await mine.click();
    await amina.id('hidden-notice').waitFor();
    expect(
      (await amina.screen('place-screen')).includes('masqué à la suite de signalements'),
      'explanation',
    );
    await amina.shot('community-hidden');
  });

  await check('a host asking to be delisted is obeyed at once', async () => {
    const elias = people.find((person) => person.name === 'Elias');
    await elias.openPlace(shared(CAFE));
    await elias.id('owner-removal').click();
    await elias.id('report-screen').waitFor();
    expect((await elias.screen('report-screen')).includes('responsable de ce lieu'), 'intro');
    await elias.id('report-submit').click();
    await elias.id('report-done').waitFor();
    elias.userId = lastSignUp();
    const row = await place(CAFE);
    expect(row.status === 'hidden' && row.report_count === 1, JSON.stringify(row));
    expect(row.confirmations === 2, 'its confirmations were lost');

    await chadi.openMap();
    await chadi.row(shared(LIBRARY)).waitFor();
    expect((await chadi.row(shared(CAFE)).count()) === 0, 'still listed for the others');
  });

  await check('nobody can list a place again where its host asked for its removal', async () => {
    await chadi.addPlace({
      lat: 45.50301,
      lng: -73.57001,
      name: 'Chez Médina',
      category: 'restaurant',
      acceptRules: true,
    });
    await chadi.id('submit-error').waitFor();
    expect(
      (await chadi.screen('add-screen')).includes(
        'Un lieu a été retiré de la carte à cet endroit, à la demande de son responsable.',
      ),
      'message',
    );
    expect(
      (await emulator.sql(`select 1 as x from public.places where name = 'Chez Médina'`)).length ===
        0,
      'the place was created',
    );
  });

  await check(
    'an account cannot ask, "as the host", for place after place to be removed',
    async () => {
      // Elias already asked for one. A second is accepted; a third is refused with an explanation.
      const elias = people.find((person) => person.name === 'Elias');
      const spare = await emulator.sql(
        `insert into public.places (name, category, lat, lng) values
         ('Retrait deux', 'other', 45.5052, -73.5601), ('Retrait trois', 'other', 45.5062, -73.5611)
       returning id, name`,
      );
      const idOf = (name) => shared(spare.find((row) => row.name === name).id);
      for (const [name, accepted] of [
        ['Retrait deux', true],
        ['Retrait trois', false],
      ]) {
        await elias.openPlace(idOf(name));
        await elias.id('owner-removal').click();
        await elias.id('report-submit').click();
        if (accepted) {
          await elias.id('report-done').waitFor();
        } else {
          await elias.page
            .getByText('Vous avez déjà demandé le retrait de plusieurs lieux')
            .waitFor();
        }
      }
      const left = await emulator.sql(
        `select name, status from public.places where name like 'Retrait %' order by name`,
      );
      expect(left[0].status === 'hidden' && left[1].status === 'active', JSON.stringify(left));
    },
  );

  /* ====================================================================================== */
  console.log('editing and deleting');
  let atlas = null;

  await check('the author edits a place and everyone sees the new version', async () => {
    await amina.addPlace({
      lat: 45.5005,
      lng: -73.572,
      name: 'Salle de sport Atlas',
      category: 'community',
    });
    await amina.id('place-screen').waitFor();
    atlas = (
      await emulator.sql(`select id from public.places where name = 'Salle de sport Atlas'`)
    )[0];
    await amina.id('edit-place').click();
    await amina.id('add-screen').waitFor();
    expect(
      (await amina.screen('add-screen')).includes('ses confirmations repartent de zéro'),
      'no warning that renaming or moving resets the confirmations',
    );
    expect(
      (await amina.id('field-name').inputValue()) === 'Salle de sport Atlas',
      'form not pre-filled',
    );
    await amina.id('field-name').fill('Salle de sport Atlas (2e étage)');
    await amina.id('submit-place').click();
    await amina.id('place-title').getByText('Salle de sport Atlas (2e étage)').waitFor();
    const updates = emulator.calls('update_place');
    expect(
      updates.length === 1 && updates[0].userId === amina.userId && updates[0].status === 200,
      'update_place calls',
    );

    await bilal.openMap();
    await bilal.row(shared(atlas.id)).waitFor();
    expect(
      (await bilal.text(bilal.row(shared(atlas.id)))).includes('Salle de sport Atlas (2e étage)'),
      'the others see the old name',
    );
  });

  await check('nobody else can open the edit form of a place', async () => {
    await bilal.page.goto(`${origin}/add?id=${encodeURIComponent(shared(atlas.id))}`);
    await bilal.id('map-screen').waitFor();
    expect((await bilal.id('add-screen').count()) === 0, 'the edit form opened');
    expect(emulator.calls('update_place').length === 1, 'an update was sent');
  });

  await check('the author deletes a place, for everyone', async () => {
    await amina.id('delete-place').click();
    await amina.id('map-screen').waitFor();
    expect((await place(atlas.id)) === null, 'still in the database');
    await bilal.openMap();
    await bilal.row(shared(LIBRARY)).waitFor();
    expect((await bilal.row(shared(atlas.id)).count()) === 0, 'still listed for the others');
    await bilal.openPlace(shared(atlas.id));
    await bilal.id('place-missing').waitFor();
  });

  /* ====================================================================================== */
  console.log('limits and failures');

  await check('the daily limit of new places is explained, not shown as a crash', async () => {
    // Amina already added places today; as if she had reached the limit of ten.
    await emulator.exec(
      `insert into public.places (created_by, name, category, lat, lng)
       select :'author'::uuid, 'Déjà ajouté ' || n, 'other', 10 + n * 0.01, 10 from generate_series(1, 9) n;
       update private.daily_usage set n = 10 where user_id = :'author'::uuid and kind = 'place';`,
      { author: amina.userId },
    );
    await amina.addPlace({ lat: 45.51, lng: -73.59, name: 'Onzième lieu', category: 'other' });
    await amina.id('submit-error').waitFor();
    expect(
      (await amina.screen('add-screen')).includes(
        "Vous avez beaucoup contribué aujourd'hui. Réessayez demain.",
      ),
      'message',
    );
  });

  await check(
    'a project that refuses anonymous accounts gives a clear message, and nothing typed is lost',
    async () => {
      const fatima = await arrive('Fatima');
      await fatima.start();
      emulator.setAnonymousSignIns(false);
      await fatima.addPlace({
        lat: 45.498,
        lng: -73.561,
        name: 'Épicerie Zitouna',
        category: 'shop',
        acceptRules: true,
      });
      await fatima.id('submit-error').waitFor();
      emulator.setAnonymousSignIns(true);
      const screen = await fatima.screen('add-screen');
      expect(
        screen.includes('Service momentanément indisponible. Réessayez plus tard.'),
        'message',
      );
      expect((await fatima.id('field-name').inputValue()) === 'Épicerie Zitouna', 'name lost');
      expect(
        emulator.calls('create_place').every((call) => call.userId !== null),
        'sent anyway',
      );
      // Once the project is set right, the same form goes through.
      await fatima.id('submit-place').click();
      await fatima.id('place-screen').waitFor();
      expect((await fatima.screen('place-screen')).includes('Épicerie Zitouna'), 'not created');
    },
  );

  await check('an expired session is renewed without the person noticing', async () => {
    emulator.expireAccessTokens();
    const before = emulator.log.length;
    await dalia.openPlace(shared(LIBRARY));
    await dalia.id('prayed-here').click();
    await dalia.page.getByText('Vous avez prié ici').waitFor();
    const since = emulator.log.slice(before);
    expect(
      since.some((entry) => entry.status === 401 && entry.response.includes('PGRST301')),
      'the expired token was never refused (the test proves nothing)',
    );
    const renewals = since.filter((entry) => entry.action === 'refresh');
    expect(
      renewals.length === 1 && renewals[0].status === 200 && renewals[0].userId === dalia.userId,
      `renewals: ${renewals.length}`,
    );
    expect(!since.some((entry) => entry.action === 'signup'), 'a new account replaced the old one');
    const mine = await emulator.sql(
      `select 1 as found from public.place_confirmations where place_id = :'place'::uuid and user_id = :'person'::uuid`,
      { place: LIBRARY, person: dalia.userId },
    );
    expect(mine.length === 1, 'the confirmation was not recorded for the same account');
  });

  await check('when the shared database is down, OpenStreetMap places still show', async () => {
    emulator.setDown(true);
    await chadi.openMap();
    await chadi.row('osm:node/1').waitFor();
    await chadi.page.getByText('Les lieux partagés').waitFor();
    emulator.setDown(false);
    await chadi.page.getByText('Réessayer').click();
    await chadi.row(shared(LIBRARY)).waitFor();
  });

  /* ====================================================================================== */
  console.log('erasing my data');

  await check("erasing removes a person's account, confirmations and reports", async () => {
    await dalia.page.goto(`${origin}/settings`);
    await dalia.id('settings-erase').click();
    await dalia.id('settings-message').waitFor();
    expect((await dalia.screen('settings-message')).includes('effacées'), 'no confirmation');
    const left = await emulator.sql(
      `select (select count(*) from auth.users where id = :'person'::uuid)::int as accounts,
              (select count(*) from public.place_confirmations where user_id = :'person'::uuid)::int as confirmations,
              (select count(*) from public.place_reports where user_id = :'person'::uuid)::int as reports`,
      { person: dalia.userId },
    );
    expect(
      left[0].accounts === 0 && left[0].confirmations === 0 && left[0].reports === 0,
      JSON.stringify(left[0]),
    );
    const stored = await dalia.page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.includes('supabase')),
    );
    expect(stored.length === 0, `session left on the device: ${stored}`);
  });

  await check('a later contribution starts a brand-new account', async () => {
    const before = signUps();
    await dalia.openPlace(shared(LIBRARY));
    await dalia.id('prayed-here').click();
    await dalia.page.getByText('Vous avez prié ici').waitFor();
    expect(signUps() === before + 1, 'no new account');
    expect(lastSignUp() !== dalia.userId, 'the erased account came back');
  });

  await check("an author's places stay on the map, no longer linked to anyone", async () => {
    await amina.page.goto(`${origin}/settings`);
    await amina.id('settings-erase').click();
    await amina.id('settings-message').waitFor();
    const left = await emulator.sql(
      `select (select count(*) from auth.users where id = :'person'::uuid)::int as accounts,
              (select count(*) from public.places where created_by = :'person'::uuid)::int as linked,
              (select count(*) from public.places where name like 'Déjà ajouté %' and created_by is null)::int as kept`,
      { person: amina.userId },
    );
    expect(
      left[0].accounts === 0 && left[0].linked === 0 && left[0].kept === 9,
      JSON.stringify(left[0]),
    );
    await amina.page.goto(`${origin}/my-places`);
    await amina.page.getByText("Vous n'avez encore ajouté aucun lieu").waitFor();
  });

  /* ====================================================================================== */
  console.log('whole session');

  await check('no script error, no crash of the stand-in, no unexpected host', async () => {
    for (const person of people) {
      expect(
        person.errors.length === 0,
        `${person.name}: ${person.errors.slice(0, 2).join(' | ')}`,
      );
    }
    const crashes = emulator.log.filter((entry) => entry.service === 'crash');
    expect(crashes.length === 0, crashes.map((entry) => entry.error).join(' | '));
    expect(unexpected.length === 0, `unexpected: ${[...new Set(unexpected)].slice(0, 3)}`);
  });

  await check('the exact position of a phone was never sent to the shared database', async () => {
    const telling = emulator.log.filter((entry) => {
      const sent = JSON.stringify(entry.args ?? entry.body ?? {});
      return sent.includes(String(HERE.latitude)) || sent.includes(String(HERE.longitude));
    });
    expect(telling.length === 0, `sent by: ${telling.map((entry) => entry.fn ?? entry.action)}`);
  });
} finally {
  await browser.close();
  server.close();
  emulator.stop();
}

process.exit(summary());
