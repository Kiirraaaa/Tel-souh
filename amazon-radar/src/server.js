// Serveur local : http://127.0.0.1:8790 (accessible seulement depuis ton ordinateur).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, ROOT } from './config.js';
import { JsonStore } from './core/store.js';
import { hasHeaderRow, parsePastedList, rowsFromCsv } from './core/csv.js';
import { analyzeMany } from './services/analyzer.js';
import { DemoProvider, SpApiProvider } from './services/providers.js';
import { createPurchase, summarize, validatePurchase, STATUSES, PROOFS } from './services/purchases.js';
import { DEFAULT_SETTINGS, mergeSettings, withDefaults } from './settings.js';
import { CHECKLIST } from './checklist.js';

const MAX_BODY = 5 * 1024 * 1024;
const MAX_ITEMS = 300;
const PUBLIC_DIR = join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

export function createApp(config, { provider, store } = {}) {
  const prov = provider ?? (config.demo ? new DemoProvider() : new SpApiProvider(config));
  const db = store ?? new JsonStore(config.dataDir);

  const getSettings = async () => withDefaults(await db.read('settings', DEFAULT_SETTINGS));

  const routes = {
    'GET /api/status': async () => ({
      mode: prov.mode,
      marketplace: config.marketplaceKey,
      domain: config.marketplace.domain,
      currency: config.marketplace.currency,
      sellerIdSet: Boolean(config.creds.sellerId),
    }),

    'GET /api/check': async () => prov.check(),

    'GET /api/settings': getSettings,
    'PUT /api/settings': async ({ body }) => {
      const current = await getSettings();
      const { settings, errors } = mergeSettings(current, body);
      if (errors.length) return httpError(400, errors.join(', '));
      await db.write('settings', settings);
      return settings;
    },

    'POST /api/analyze': async ({ body }) => {
      let parsed;
      if (typeof body?.csv === 'string') parsed = rowsFromCsv(body.csv);
      // Texte collé avec une ligne d'en-têtes (copie depuis Google Sheets / export SAS) : même lecture qu'un CSV.
      else if (typeof body?.text === 'string') parsed = hasHeaderRow(body.text) ? rowsFromCsv(body.text) : parsePastedList(body.text);
      else return httpError(400, 'Envoie { text } (liste collée) ou { csv } (fichier).');
      const skipped = [...parsed.skipped];

      // Lignes sans ASIN mais avec code-barres : on cherche l'ASIN sur Amazon.
      const needCodes = [...new Set(parsed.items.filter((it) => !it.asin && it.upc).map((it) => it.upc))];
      if (needCodes.length > MAX_ITEMS) return httpError(400, `Maximum ${MAX_ITEMS} codes-barres par analyse (reçu ${needCodes.length}).`);
      let found = new Map();
      if (needCodes.length) {
        const res = await prov.resolveCodes(needCodes);
        found = res.found;
        for (const f of res.failed) skipped.push({ line: null, reason: `code-barres ${f.code} : recherche impossible (${f.error})` });
      }
      const failedCodes = new Set(skipped.filter((x) => x.reason.startsWith('code-barres')).map((x) => x.reason.split(' ')[1]));
      const resolved = [];
      for (const it of parsed.items) {
        if (it.asin) {
          resolved.push(it);
        } else if (found.has(it.upc)) {
          const candidates = found.get(it.upc);
          // Un code-barres peut correspondre à plusieurs fiches (unité, paquet…) : on les analyse toutes.
          for (const c of candidates) {
            resolved.push({ ...it, asin: c.asin, title: it.title ?? c.title, candidates: candidates.length, altAsins: candidates.filter((x) => x.asin !== c.asin).map((x) => x.asin) });
          }
        } else if (!failedCodes.has(it.upc)) {
          skipped.push({ line: it.line ?? null, reason: `code-barres ${it.upc} introuvable sur ${config.marketplace.domain}` });
        }
      }

      // Dédoublonne par ASIN (garde la première ligne).
      const seen = new Set();
      const items = resolved.filter((it) => (seen.has(it.asin) ? false : seen.add(it.asin)));
      if (items.length === 0) return httpError(400, 'Aucun produit valide trouvé.', { skipped });
      if (items.length > MAX_ITEMS) return httpError(400, `Maximum ${MAX_ITEMS} produits par analyse (reçu ${items.length}).`);
      const settings = await getSettings();
      const results = await analyzeMany(prov, items, settings);
      const at = new Date().toISOString();
      await db.update('analyses', [], (list) => [...results.map((r) => ({ ...r, analyzedAt: at })), ...list].slice(0, 1000));
      return { results, skipped, columns: parsed.columns ?? {} };
    },
    'GET /api/analyses': async () => db.read('analyses', []),
    'DELETE /api/analyses': async () => {
      await db.write('analyses', []);
      return { ok: true };
    },

    'GET /api/purchases': async () => {
      const list = await db.read('purchases', []);
      const { costs } = await getSettings();
      const taxRate = costs.taxRegistered || !costs.purchaseTaxable ? 0 : costs.taxRate;
      return { purchases: list, summary: summarize(list, taxRate), statuses: STATUSES, proofs: PROOFS };
    },
    'POST /api/purchases': async ({ body }) => {
      const { purchase, errors } = createPurchase(body ?? {});
      if (errors) return httpError(400, errors.join(', '));
      await db.update('purchases', [], (list) => [purchase, ...list]);
      return purchase;
    },
    'PATCH /api/purchases/:id': async ({ body, params }) => {
      const { value, errors } = validatePurchase(body ?? {}, { partial: true });
      if (errors.length) return httpError(400, errors.join(', '));
      let found = null;
      await db.update('purchases', [], (list) =>
        list.map((p) => {
          if (p.id !== params.id) return p;
          found = { ...p, ...value, updatedAt: new Date().toISOString() };
          return found;
        }),
      );
      return found ?? httpError(404, 'Achat introuvable');
    },
    'DELETE /api/purchases/:id': async ({ params }) => {
      let removed = false;
      await db.update('purchases', [], (list) =>
        list.filter((p) => {
          if (p.id === params.id) removed = true;
          return p.id !== params.id;
        }),
      );
      return removed ? { ok: true } : httpError(404, 'Achat introuvable');
    },

    'GET /api/checklist': async () => {
      const state = await db.read('checklist', {});
      return CHECKLIST.map((stage) => ({ ...stage, steps: stage.steps.map((s) => ({ ...s, done: Boolean(state[s.id]) })) }));
    },
    'PUT /api/checklist/:id': async ({ params, body }) => {
      const exists = CHECKLIST.some((st) => st.steps.some((s) => s.id === params.id));
      if (!exists) return httpError(404, 'Étape inconnue');
      if (typeof body?.done !== 'boolean') return httpError(400, 'done doit être vrai ou faux');
      await db.update('checklist', {}, (state) => ({ ...state, [params.id]: body.done }));
      return { id: params.id, done: body.done };
    },

    'GET /api/inventory': async () => {
      if (prov.mode !== 'live') return { items: [], demo: true };
      const purchases = await db.read('purchases', []);
      const items = await prov.inventory();
      // Relie le stock Amazon à tes achats, par ASIN.
      return {
        items: items.map((it) => {
          const mine = purchases.filter((p) => p.asin === it.asin);
          const units = mine.reduce((s, p) => s + p.quantity, 0);
          const cost = mine.reduce((s, p) => s + p.quantity * p.unitCost, 0);
          return { ...it, purchasedUnits: units, avgUnitCost: units ? Math.round((cost / units) * 100) / 100 : null };
        }),
      };
    },
  };

  const compiled = Object.entries(routes).map(([key, handler]) => {
    const [method, pattern] = key.split(' ');
    const names = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => (names.push(n), '([^/]+)')) + '$');
    return { method, re, names, handler };
  });

  return async function handle(req, res) {
    try {
      // Protection contre le « DNS rebinding » : un site web qui fait pointer son nom vers
      // 127.0.0.1 enverrait un Host étranger. Seuls les noms locaux sont acceptés.
      if (!isLocalHost(req.headers.host, config.host)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('Hôte refusé');
        return;
      }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        // Protection contre les requêtes envoyées par d'autres sites (CSRF).
        if (req.method !== 'GET' && req.headers.origin && !isLocalOrigin(req.headers.origin, req.headers.host)) {
          return send(res, 403, { error: 'Origine refusée' });
        }
        for (const r of compiled) {
          if (r.method !== req.method) continue;
          const m = url.pathname.match(r.re);
          if (!m) continue;
          let params;
          try {
            params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
          } catch {
            return send(res, 400, { error: 'Adresse invalide' });
          }
          const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req) : undefined;
          const out = await r.handler({ body, params, query: url.searchParams });
          if (out instanceof HttpError) return send(res, out.status, { error: out.message, ...out.extra });
          return send(res, 200, out);
        }
        return send(res, 404, { error: 'Route inconnue' });
      }
      return serveStatic(url.pathname, res);
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      console.error(err);
      return send(res, err.status && err.status < 600 ? 502 : 500, { error: err.message });
    }
  };
}

class HttpError {
  constructor(status, message, extra = {}) {
    this.status = status;
    this.message = message;
    this.extra = extra;
  }
}
const httpError = (status, message, extra) => new HttpError(status, message, extra);

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]', '::1'];

function hostnameOf(hostHeader) {
  try {
    return new URL(`http://${hostHeader}`).hostname;
  } catch {
    return null;
  }
}

export function isLocalHost(hostHeader, configuredHost) {
  if (!hostHeader) return false;
  const name = hostnameOf(hostHeader);
  if (!name) return false;
  if (LOOPBACK.includes(name)) return true;
  // HOST réglé sur une adresse précise (ex. réseau local) : on l'accepte aussi.
  return Boolean(configuredHost) && !['0.0.0.0', '::'].includes(configuredHost) && name === configuredHost;
}

function isLocalOrigin(origin, hostHeader) {
  try {
    const o = new URL(origin);
    const h = new URL(`http://${hostHeader}`);
    return o.hostname === h.hostname && o.port === h.port;
  } catch {
    return false;
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let tooBig = false;
    req.on('data', (c) => {
      if (tooBig) return; // on laisse finir l'envoi sans le garder, pour pouvoir répondre 413
      size += c.length;
      if (size > MAX_BODY) {
        tooBig = true;
        chunks.length = 0;
        reject(new HttpError(413, 'Fichier trop gros (max 5 Mo)'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return;
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'JSON invalide'));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

async function serveStatic(pathname, res) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = normalize(join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + sep)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Introuvable');
  }
}

// Démarrage direct : `npm start`, `node src/server.js` ou `node src/server`
const self = fileURLToPath(import.meta.url);
const entry = process.argv[1] ? resolve(process.argv[1]) : '';
if (entry === self || `${entry}.js` === self) {
  const config = loadConfig();
  const server = createServer(createApp(config));
  server.listen(config.port, config.host, () => {
    console.log(`\nAmazon Radar : http://${config.host}:${config.port}`);
    console.log(config.demo ? 'Mode DÉMO (données inventées). Ajoute tes accès SP-API dans .env pour les vraies données.\n' : `Mode RÉEL : ${config.marketplace.domain}\n`);
  });
}
