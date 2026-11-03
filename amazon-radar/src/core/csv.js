// Lecture des fichiers CSV (exports SellerAmp SAS via Google Sheets, listes de
// prix de fournisseurs) et des listes collées à la main.

const ASIN_RE = /^[A-Z0-9]{10}$/;
const BOM_RE = /^﻿/;

/**
 * Code-barres UPC (12), EAN (13 ou 8) ou GTIN (14).
 * Excel retire souvent les zéros de tête d'un UPC : on les remet (10 ou 11 chiffres → 12).
 */
export function normalizeUpc(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (/^\d+(\.\d+)?[eE]\+\d+$/.test(raw)) return null; // notation scientifique d'Excel : chiffres perdus
  let s = raw.replace(/[\s-]/g, '');
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  if (!/^\d{8,14}$/.test(s)) return null;
  if (s.length === 10 || s.length === 11) s = s.padStart(12, '0');
  return s;
}

export function identifierType(code) {
  if (code.length === 12) return 'UPC';
  if (code.length === 13 || code.length === 8) return 'EAN';
  return 'GTIN';
}

export function normalizeAsin(value) {
  if (value == null) return null;
  const s = String(value).trim().toUpperCase();
  return ASIN_RE.test(s) ? s : null;
}

/** Détecte le séparateur le plus probable sur la première ligne. */
function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  let best = ',';
  let bestCount = -1;
  for (const d of [',', ';', '\t']) {
    const count = firstLine.split(d).length - 1;
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Parse un CSV (guillemets, guillemets doublés, retours de ligne dans les champs).
 * Retourne les lignes non vides et, pour chacune, son numéro de ligne dans le fichier.
 */
function parseCsvWithLines(text, delimiter) {
  const src = String(text).replace(BOM_RE, '');
  const d = delimiter ?? detectDelimiter(src);
  const rows = [];
  const lines = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let physical = 1; // ligne courante dans le fichier
  let rowStart = 1;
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
        if (c === '\n') physical++;
        field += c;
      }
    } else if (c === '"' && field === '') {
      // Un guillemet n'ouvre une citation qu'en début de champ ; ailleurs (ex. 12" long) c'est un caractère normal.
      inQuotes = true;
    } else if (c === d) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      lines.push(rowStart);
      physical++;
      rowStart = physical;
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
    lines.push(rowStart);
  }
  const keep = rows.map((r, i) => [r, lines[i]]).filter(([r]) => r.some((v) => v.trim() !== ''));
  return { rows: keep.map(([r]) => r), lines: keep.map(([, l]) => l), delimiter: d };
}

export function parseCsv(text, delimiter) {
  return parseCsvWithLines(text, delimiter).rows;
}

/**
 * Convertit un montant en nombre : « 12,99 $ », « $12.99 », « 1 234,50 », « 1,299 » (mille),
 * « C$ 7 ». Retourne null si le texte n'est pas un montant ou s'il est dans une autre devise
 * (USD, €, £) : l'app calcule tout en dollars canadiens et ne devine pas le taux de change.
 */
export function parseMoney(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (/USD|US\$|€|£|EUR|GBP/i.test(raw)) return null;
  let s = raw.replace(/CAD|CA\$|C\$|\$|[\s  ]/gi, '');
  if (s === '') return null;
  if (s.includes(',') && s.includes('.')) {
    // 1,234.50 (anglais) ou 1.234,50 (européen) : le dernier séparateur est la décimale
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (/^-?\d{1,3}(,\d{3})+$/.test(s)) {
    s = s.replace(/,/g, ''); // 1,299 / 12,999 / 1,299,000 : séparateurs de milliers
  } else if (s.includes(',')) {
    s = s.replace(',', '.'); // 12,99 : virgule décimale
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Noms de colonnes reconnus (en minuscules, sans accents, espaces, ponctuation, ni « de / d' / du »).
// L'ordre compte : l'alias le plus précis est essayé en premier.
const COLUMN_ALIASES = {
  asin: ['asin'],
  salePrice: ['saleprice', 'sellprice', 'sellingprice', 'buyboxprice', 'buybox', 'prixvente', 'prixamazon', 'prixbuybox'],
  cost: ['cost', 'costprice', 'buycost', 'buyprice', 'purchaseprice', 'unitcost', 'cogs', 'prixachat', 'coutachat', 'coutunitaire', 'prixunitaire', 'prixfournisseur', 'prixgros', 'wholesaleprice', 'wholesale', 'cout', 'prix'],
  quantity: ['quantity', 'qty', 'units', 'quantite', 'qte'],
  title: ['title', 'productname', 'name', 'titre', 'produit', 'nomproduit', 'titreproduit', 'description'],
  source: ['source', 'sourceurl', 'supplier', 'supplierurl', 'store', 'url', 'link', 'fournisseur', 'magasin', 'lien'],
  upc: ['upc', 'ean', 'gtin', 'barcode', 'codebarre', 'codebarres', 'codeupc'],
  notes: ['allnotes', 'notes', 'note', 'comment', 'comments', 'commentaire', 'commentaires', 'tags'],
  estSales: ['estimatedsales', 'estsales', 'monthlysales', 'ventesestimees', 'ventesmois', 'ventesparmois'],
};

export const keyOf = (h) =>
  String(h)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\b[dl]['’]/g, ' ')
    .replace(/\b(de|du|des)\b/g, ' ')
    .replace(/[^a-z0-9]/g, '');

export function mapColumns(headers) {
  const map = {};
  const keys = headers.map(keyOf);
  const used = new Set();
  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    for (const alias of aliases) {
      const idx = keys.indexOf(alias);
      if (idx !== -1 && !used.has(idx)) {
        map[field] = idx;
        used.add(idx);
        break;
      }
    }
  }
  return map;
}

/** Montant positif ou nul, sinon raison du refus. */
function money(value, label) {
  if (value === undefined || value === null || String(value).trim() === '') return { value: null };
  if (/USD|US\$|€|£|EUR|GBP/i.test(String(value))) return { value: null, warning: `${label} dans une autre devise, ignoré : « ${value} » (l'app calcule en dollars canadiens)` };
  const n = parseMoney(value);
  if (n === null) return { value: null, warning: `${label} illisible : « ${value} »` };
  if (n < 0) return { error: `${label} négatif : « ${value} »` };
  return { value: n };
}

/**
 * Transforme un CSV en lignes { asin, cost, quantity, title, source, salePrice, upc, notes, line }.
 * Les lignes inutilisables sont renvoyées dans `skipped` avec leur numéro et la raison.
 */
export function rowsFromCsv(text) {
  const { rows, lines, delimiter } = parseCsvWithLines(text);
  if (rows.length === 0) return { items: [], skipped: [], columns: {} };
  const headers = rows[0];
  const columns = mapColumns(headers);
  if (columns.asin === undefined && columns.upc === undefined) {
    // Pas d'en-tête reconnu : on tente le format « collé ».
    return { ...parsePastedList(text), columns: {} };
  }
  if (headers.length === 1) {
    // En-tête d'une seule colonne (« ASIN ») suivi de lignes « ASIN coût » séparées par des espaces.
    const rest = String(text).replace(BOM_RE, '').split(/\r?\n/).slice(1).join('\n');
    const pasted = parsePastedList(rest);
    const shift = (x) => ({ ...x, line: x.line + 1 });
    return { items: pasted.items.map(shift), skipped: pasted.skipped.map(shift), columns: { asin: headers[0] } };
  }
  const items = [];
  const skipped = [];
  rows.slice(1).forEach((r, i) => {
    const line = lines[i + 1];
    if (delimiter === ',' && r.length > headers.length && r.slice(headers.length).some((v) => v.trim() !== '')) {
      skipped.push({ line, reason: "plus de colonnes que l'en-tête (virgule décimale ?) : utilise le point-virgule ou une tabulation comme séparateur" });
      return;
    }
    const pick = (f) => (columns[f] === undefined ? undefined : r[columns[f]]?.trim());
    const asin = columns.asin === undefined ? null : normalizeAsin(r[columns.asin]);
    const upc = normalizeUpc(pick('upc'));
    if (!asin && !upc) {
      const shown = columns.asin !== undefined && pick('asin') ? `ASIN invalide : « ${pick('asin')} »` : `ni ASIN ni code-barres valide`;
      skipped.push({ line, reason: shown });
      return;
    }
    const cost = money(pick('cost'), 'Coût');
    const sale = money(pick('salePrice'), 'Prix de vente');
    const bad = cost.error || sale.error;
    if (bad) {
      skipped.push({ line, reason: bad });
      return;
    }
    const qty = parseMoney(pick('quantity'));
    const est = parseMoney(String(pick('estSales') ?? '').replace(/^[><~≈+]+/, ''));
    const warnings = [cost.warning, sale.warning].filter(Boolean);
    items.push({
      asin, // null si seul le code-barres est connu : l'app cherchera l'ASIN
      cost: cost.value,
      quantity: qty && qty > 0 ? Math.round(qty) : null,
      title: pick('title') || null,
      source: pick('source') || null,
      salePrice: sale.value,
      upc,
      notes: pick('notes') || null,
      estSales: est !== null && est >= 0 ? est : null,
      line,
      ...(warnings.length ? { warnings } : {}),
    });
  });
  return { items, skipped, columns: Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, headers[v]])) };
}

/**
 * Liste collée : une ligne par produit, ASIN puis coût facultatif.
 * Exemples : « B08N5WRWNW 12.99 », « B08N5WRWNW;12,99 », « B08N5WRWNW, 12,99 », « B08N5WRWNW ».
 */
export function parsePastedList(text) {
  const items = [];
  const skipped = [];
  String(text)
    .replace(BOM_RE, '')
    .split(/\r?\n/)
    .forEach((rawLine, i) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
      const line = i + 1;
      // ASIN au début, séparé du reste par une virgule, un point-virgule, une tabulation ou des espaces.
      const m = trimmed.match(/^([^\s,;\t]+)\s*[,;\t]?\s*(.*)$/);
      const asin = normalizeAsin(m?.[1]);
      if (!asin) {
        skipped.push({ line, reason: `ASIN invalide : « ${m?.[1] ?? trimmed} »` });
        return;
      }
      const rest = (m[2] ?? '').trim();
      let cost = null;
      if (rest) {
        // Le coût suit l'ASIN. « 1 299,99 » (espaces de milliers) est un seul montant ;
        // sinon on prend le premier mot (« 12.99 3 » → 12.99).
        const segment = rest.split(/[;\t]/)[0].trim();
        if (/USD|US\$|€|£|EUR|GBP/i.test(segment)) {
          skipped.push({ line, reason: `Coût dans une autre devise : « ${segment} » (l'app calcule en dollars canadiens)` });
          return;
        }
        const cleaned = segment.replace(/CAD|CA\$|C\$|\$/gi, '').trim();
        const costText = /^-?\d{1,3}([   ]\d{3})+([.,]\d+)?$/.test(cleaned) ? cleaned : cleaned.split(/\s+/)[0];
        const c = money(costText, 'Coût');
        if (c.error) {
          skipped.push({ line, reason: c.error });
          return;
        }
        if (c.value === null && c.warning) {
          skipped.push({ line, reason: c.warning });
          return;
        }
        cost = c.value;
      }
      items.push({ asin, cost, quantity: null, title: null, source: null, salePrice: null, upc: null, notes: null, line });
    });
  return { items, skipped };
}

/** Le texte collé commence-t-il par une ligne d'en-têtes (ex. copie depuis Google Sheets) ? */
export function hasHeaderRow(text) {
  const first = String(text).replace(BOM_RE, '').split(/\r?\n/, 1)[0] ?? '';
  const cols = mapColumns(first.split(/[,;\t]/));
  return cols.asin !== undefined || cols.upc !== undefined;
}
