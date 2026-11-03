import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { DemoProvider } from '../src/services/providers.js';
import { MARKETPLACES } from '../src/config.js';

let server;
let base;
let dir;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'radar-'));
  const config = { demo: true, marketplaceKey: 'CA', marketplace: MARKETPLACES.CA, creds: {}, dataDir: dir };
  server = createServer(createApp(config, { provider: new DemoProvider() }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const call = async (method, path, body, headers = {}) => {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};

test('statut en mode démo', async () => {
  const { status, data } = await call('GET', '/api/status');
  assert.equal(status, 200);
  assert.equal(data.mode, 'demo');
  assert.equal(data.currency, 'CAD');
});

test('analyse d\'une liste collée', async () => {
  const { status, data } = await call('POST', '/api/analyze', { text: 'B08N5WRWNW 12.99\nB07XJ8C8F5 3\nB08N5WRWNW 1\nmauvais' });
  assert.equal(status, 200);
  assert.equal(data.results.length, 2); // doublon retiré
  assert.equal(data.skipped.length, 1);
  for (const r of data.results) {
    assert.ok(['ACHETER', 'À VÉRIFIER', 'PASSER'].includes(r.verdict));
    assert.ok(r.reasons.length > 0);
    assert.equal(r.mode, 'demo');
  }
  const hist = await call('GET', '/api/analyses');
  assert.equal(hist.data.length, 2);
});

test('analyse : erreurs de saisie', async () => {
  assert.equal((await call('POST', '/api/analyze', { text: 'rien' })).status, 400);
  assert.equal((await call('POST', '/api/analyze', {})).status, 400);
});

test('analyse d\'un CSV SAS', async () => {
  const csv = 'ASIN,Title,Cost\nB0C1234567,Truc,"9,99"\n';
  const { status, data } = await call('POST', '/api/analyze', { csv });
  assert.equal(status, 200);
  assert.equal(data.results[0].cost, 9.99);
  assert.equal(data.columns.cost, 'Cost');
});

test('journal d\'achats : créer, modifier, supprimer', async () => {
  const created = await call('POST', '/api/purchases', { asin: 'b08n5wrwnw', quantity: 3, unitCost: 10, proof: 'facture', supplier: 'Walmart' });
  assert.equal(created.status, 200);
  assert.equal(created.data.asin, 'B08N5WRWNW');
  assert.equal(created.data.status, 'acheté');
  const bad = await call('POST', '/api/purchases', { asin: 'x', quantity: 0, unitCost: -1 });
  assert.equal(bad.status, 400);
  const patched = await call('PATCH', `/api/purchases/${created.data.id}`, { status: 'envoyé' });
  assert.equal(patched.data.status, 'envoyé');
  assert.equal((await call('PATCH', `/api/purchases/${created.data.id}`, { status: 'inventé' })).status, 400);
  const list = await call('GET', '/api/purchases');
  assert.equal(list.data.summary.units, 3);
  // Non inscrit à la TPS/TVQ par défaut : l'argent investi inclut la taxe non récupérable.
  assert.equal(list.data.summary.invested, 34.49);
  assert.equal(list.data.summary.taxIncluded, true);
  assert.equal(list.data.summary.withoutInvoice, 0);
  assert.equal((await call('DELETE', `/api/purchases/${created.data.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/purchases/${created.data.id}`)).status, 404);
});

test('réglages : validation et sauvegarde', async () => {
  const ok = await call('PUT', '/api/settings', { criteria: { minRoi: 0.4 }, costs: { taxRegistered: true } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.criteria.minRoi, 0.4);
  assert.equal(ok.data.costs.taxRegistered, true);
  assert.equal((await call('PUT', '/api/settings', { criteria: { minRoi: -1 } })).status, 400);
  const again = await call('GET', '/api/settings');
  assert.equal(again.data.criteria.minRoi, 0.4);
});

test('plan : cocher une étape', async () => {
  const { data } = await call('GET', '/api/checklist');
  assert.ok(Array.isArray(data));
  if (data.length === 0) return;
  const id = data[0].steps[0].id;
  assert.equal((await call('PUT', `/api/checklist/${id}`, { done: true })).status, 200);
  const after = await call('GET', '/api/checklist');
  assert.equal(after.data[0].steps[0].done, true);
  assert.equal((await call('PUT', '/api/checklist/inconnue', { done: true })).status, 404);
});

test('sécurité : requête d\'un autre site refusée, fichiers hors public/ refusés', async () => {
  const r = await call('POST', '/api/purchases', { asin: 'B08N5WRWNW', quantity: 1, unitCost: 1 }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  const res = await fetch(base + '/..%2fpackage.json');
  assert.notEqual(res.status, 200);
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Amazon Radar/);
});

test('liste fournisseur : code-barres → ASIN puis analyse', async () => {
  const csv = 'UPC,Description,Cost\n062911234567,Savon,3.50\n012345678905,Shampoing,4\n';
  const { status, data } = await call('POST', '/api/analyze', { csv });
  assert.equal(status, 200);
  assert.equal(data.results.length + data.skipped.length, 2);
  for (const r of data.results) assert.match(r.asin, /^B0[A-Z0-9]{8}$/);
});

import { request as httpRequest } from 'node:http';
const raw = (method, path, headers, body) =>
  new Promise((resolve, reject) => {
    const u = new URL(base + path);
    const req = httpRequest({ host: u.hostname, port: u.port, path: u.pathname, method, headers }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });

test('sécurité : DNS rebinding (Host étranger) refusé, même en GET', async () => {
  const port = new URL(base).port;
  const r1 = await raw('GET', '/api/purchases', { host: `attacker.example:${port}` });
  assert.equal(r1.status, 403);
  const r2 = await raw('POST', '/api/purchases', { host: `attacker.example:${port}`, origin: `http://attacker.example:${port}`, 'content-type': 'application/json' }, JSON.stringify({ asin: 'B08N5WRWNW', quantity: 1, unitCost: 1 }));
  assert.equal(r2.status, 403);
  const ok = await raw('GET', '/api/status', { host: `localhost:${port}` });
  assert.equal(ok.status, 200);
});

test('erreurs propres : adresse mal encodée → 400, corps trop gros → 413', async () => {
  assert.equal((await call('PATCH', '/api/purchases/%E0%A4%A', { status: 'vendu' })).status, 400);
  const big = await call('POST', '/api/analyze', { text: 'x'.repeat(6 * 1024 * 1024) });
  assert.equal(big.status, 413);
});

test('écritures simultanées : le fichier reste valide', async () => {
  await Promise.all(Array.from({ length: 20 }, (_, i) => call('PUT', '/api/settings', { criteria: { minProfit: i + 1 } })));
  const s = await call('GET', '/api/settings');
  assert.equal(s.status, 200);
  assert.ok(s.data.criteria.minProfit >= 1);
});
