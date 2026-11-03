// Lecture des fichiers CSV (exports SellerAmp SAS, listes de fournisseurs) et
// des listes collées à la main.

const ASIN_RE = /^[A-Z0-9]{10}$/;

export function normalizeAsin(value) {
  if (value == null) return null;
  const s = String(value).trim().toUpperCase();
  return ASIN_RE.test(s) ? s : null;
}

/** Détecte le séparateur le plus probable sur la première ligne. */
function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const candidates = [',', ';', '\t'];
  let best = ',';
  let bestCount = -1;
  for (const d of candidates) {
    const count = firstLine.split(d).length - 1;
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

/** Parse un CSV (guillemets, guillemets doublés, retours de ligne dans les champs). */
export function parseCsv(text, delimiter) {
  const src = String(text).replace(/^﻿/, ''); // BOM Excel
  const d = delimiter ?? detectDelimiter(src);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === d) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

/** Convertit « 12,99 $ », « $12.99 », « 1 234,50 » en nombre. */
export function parseMoney(value) {
  if (value == null) return null;
  let s = String(value).trim().replace(/[\s $€£]|CAD|USD|CA/gi, '');
  if (s === '') return null;
  if (s.includes(',') && s.includes('.')) {
    // 1,234.50 (anglais) ou 1.234,50 (européen) : le dernier séparateur est la décimale
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Noms de colonnes reconnus (en minuscules, sans espaces ni ponctuation).
const COLUMN_ALIASES = {
  asin: ['asin'],
  cost: ['cost', 'costprice', 'buycost', 'buyprice', 'purchaseprice', 'unitcost', 'cogs', 'prixachat', 'coutachat', 'cout', 'prix', 'wholesaleprice', 'wholesale'],
  quantity: ['quantity', 'qty', 'units', 'quantite', 'qte'],
  title: ['title', 'productname', 'name', 'titre', 'produit', 'description'],
  source: ['source', 'sourceurl', 'supplier', 'supplierurl', 'store', 'url', 'link', 'fournisseur', 'magasin', 'lien'],
  salePrice: ['saleprice', 'sellprice', 'sellingprice', 'buybox', 'buyboxprice', 'prixvente'],
  upc: ['upc', 'ean', 'gtin', 'barcode', 'codebarre', 'codeupc'],
  notes: ['notes', 'note', 'comment', 'comments', 'commentaire'],
};

const keyOf = (h) => h.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

export function mapColumns(headers) {
  const map = {};
  const keys = headers.map(keyOf);
  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    // Priorité à l'alias le plus spécifique (ordre de la liste).
    for (const alias of aliases) {
      const idx = keys.indexOf(alias);
      if (idx !== -1 && !Object.values(map).includes(idx)) {
        map[field] = idx;
        break;
      }
    }
  }
  return map;
}

/**
 * Transforme un CSV en lignes { asin, cost, quantity, title, source, salePrice, upc, notes }.
 * Les lignes sans ASIN valide sont renvoyées dans `skipped` avec la raison.
 */
export function rowsFromCsv(text) {
  const rows = parseCsv(text);
  if (rows.length === 0) return { items: [], skipped: [], columns: {} };
  const headers = rows[0];
  const columns = mapColumns(headers);
  if (columns.asin === undefined) {
    // Pas d'en-tête reconnu : on tente le format « collé ».
    return { ...parsePastedList(text), columns: {} };
  }
  const items = [];
  const skipped = [];
  rows.slice(1).forEach((r, i) => {
    const asin = normalizeAsin(r[columns.asin]);
    if (!asin) {
      skipped.push({ line: i + 2, reason: `ASIN invalide : « ${r[columns.asin] ?? ''} »` });
      return;
    }
    const pick = (f) => (columns[f] === undefined ? undefined : r[columns[f]]?.trim());
    const qty = parseMoney(pick('quantity'));
    items.push({
      asin,
      cost: parseMoney(pick('cost')),
      quantity: qty && qty > 0 ? Math.round(qty) : null,
      title: pick('title') || null,
      source: pick('source') || null,
      salePrice: parseMoney(pick('salePrice')),
      upc: pick('upc') || null,
      notes: pick('notes') || null,
    });
  });
  return { items, skipped, columns: Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, headers[v]])) };
}

/**
 * Liste collée : une ligne par produit, ASIN puis coût facultatif.
 * Exemples acceptés : « B08N5WRWNW 12.99 », « B08N5WRWNW;12,99 », « B08N5WRWNW ».
 */
export function parsePastedList(text) {
  const items = [];
  const skipped = [];
  String(text)
    .split(/\r?\n/)
    .forEach((line, i) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const tokens = trimmed.split(/[\s;\t]+/);
      let first = tokens[0];
      let costText = tokens[1];
      if (first.includes(',')) {
        // « B08N5WRWNW,12.99 » ou « B08N5WRWNW,12,99 » (virgule décimale)
        const [a, ...b] = first.split(',');
        first = a;
        costText = b.length ? b.join('.') : costText;
      }
      const asin = normalizeAsin(first);
      if (!asin) {
        skipped.push({ line: i + 1, reason: `ASIN invalide : « ${first} »` });
        return;
      }
      items.push({ asin, cost: parseMoney(costText), quantity: null, title: null, source: null, salePrice: null, upc: null, notes: null });
    });
  return { items, skipped };
}
