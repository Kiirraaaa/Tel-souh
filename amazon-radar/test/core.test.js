import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeProfit, maxBuyCost, QC_TAX_RATE } from '../src/core/profit.js';
import { parseCsv, parseMoney, rowsFromCsv, parsePastedList, normalizeAsin, normalizeUpc, hasHeaderRow } from '../src/core/csv.js';
import { decide, VERDICT } from '../src/core/verdict.js';

test('profit : vendeur inscrit TPS/TVQ (taxes récupérables)', () => {
  const p = computeProfit({ salePrice: 30, amazonFees: 10, buyCost: 10, settings: { taxRegistered: true, prepCost: 0.5, inboundCost: 1 } });
  assert.equal(p.purchaseTax, 0);
  assert.equal(p.landedCost, 11.5);
  assert.equal(p.profit, 30 - 10 - 11.5);
  assert.equal(p.roi, Math.round((8.5 / 11.5) * 1000) / 1000);
});

test("profit : non inscrit, la taxe sur l'achat devient un coût (pas celle sur les frais Amazon)", () => {
  const p = computeProfit({ salePrice: 30, amazonFees: 10, buyCost: 10, settings: { taxRegistered: false } });
  assert.equal(p.purchaseTax, Math.round(10 * QC_TAX_RATE * 100) / 100);
  assert.equal(p.feeTax, 0);
  assert.ok(Math.abs(p.profit - (30 - 10 - 10 * (1 + QC_TAX_RATE))) < 0.01);
  // Exemple de la recherche : 20 $ d'achat → 22,99 $ avec taxes.
  assert.equal(computeProfit({ salePrice: 40, amazonFees: 10, buyCost: 20 }).landedCost, 23);
});

test('profit : achat non taxable (ex. épicerie de base)', () => {
  const p = computeProfit({ salePrice: 20, amazonFees: 5, buyCost: 8, settings: { purchaseTaxable: false } });
  assert.equal(p.purchaseTax, 0);
  assert.equal(p.profit, 7);
});

test('profit : refuse les valeurs invalides', () => {
  assert.throws(() => computeProfit({ salePrice: -1, amazonFees: 1, buyCost: 1 }));
  assert.throws(() => computeProfit({ salePrice: 10, amazonFees: NaN, buyCost: 1 }));
});

test("prix d'achat max respecte ROI et profit minimum", () => {
  const settings = { taxRegistered: false, prepCost: 0.5, inboundCost: 1, storageCost: 0.25 };
  for (const [salePrice, amazonFees] of [[30, 10], [60, 15], [15, 7]]) {
    const max = maxBuyCost({ salePrice, amazonFees, settings, minRoi: 0.3, minProfit: 3 });
    if (max === 0) continue;
    const p = computeProfit({ salePrice, amazonFees, buyCost: max, settings });
    assert.ok(p.roi >= 0.299, `ROI ${p.roi} pour ${salePrice}`);
    assert.ok(p.profit >= 2.99, `profit ${p.profit} pour ${salePrice}`);
    // Un cent de plus ne doit plus respecter au moins un des deux critères.
    const over = computeProfit({ salePrice, amazonFees, buyCost: max + 0.05, settings });
    assert.ok(over.roi < 0.3 || over.profit < 3);
  }
  assert.equal(maxBuyCost({ salePrice: 5, amazonFees: 5, settings }), 0);
});

test('ASIN', () => {
  assert.equal(normalizeAsin(' b08n5wrwnw '), 'B08N5WRWNW');
  assert.equal(normalizeAsin('0316769487'), '0316769487'); // livre (ISBN-10)
  assert.equal(normalizeAsin('B08N5'), null);
  assert.equal(normalizeAsin(null), null);
});

test('montants', () => {
  assert.equal(parseMoney('12,99 $'), 12.99);
  assert.equal(parseMoney('$12.99'), 12.99);
  assert.equal(parseMoney('1 234,50'), 1234.5);
  assert.equal(parseMoney('1,234.50'), 1234.5);
  assert.equal(parseMoney('1.234,50'), 1234.5);
  assert.equal(parseMoney('CA$ 7'), 7);
  assert.equal(parseMoney(''), null);
  assert.equal(parseMoney('abc'), null);
});

test('CSV : guillemets, virgules, retours de ligne, BOM', () => {
  const rows = parseCsv('﻿a,b\n"x, y","il a dit ""bonjour"""\n"multi\nligne",2\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'il a dit "bonjour"'], ['multi\nligne', '2']]);
});

test('CSV : point-virgule (Excel français) et colonnes SAS', () => {
  const csv = 'ASIN;Title;Buy Cost;Qty;Source URL\nB08N5WRWNW;Jouet;12,99;3;https://www.walmart.ca/x\nbad;X;1;1;\n';
  const { items, skipped, columns } = rowsFromCsv(csv);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], { asin: 'B08N5WRWNW', cost: 12.99, quantity: 3, title: 'Jouet', source: 'https://www.walmart.ca/x', salePrice: null, upc: null, notes: null, estSales: null, line: 2 });
  assert.equal(skipped.length, 1);
  assert.equal(columns.cost, 'Buy Cost');
});

test('CSV sans en-tête reconnu → format collé', () => {
  const { items } = rowsFromCsv('B08N5WRWNW,12.99\nB07XJ8C8F5,8,50\n');
  assert.equal(items.length, 2);
  assert.equal(items[0].cost, 12.99);
  assert.equal(items[1].cost, 8.5);
});

test('liste collée', () => {
  const { items, skipped } = parsePastedList('B08N5WRWNW 12.99\nB07XJ8C8F5 8,50\n\nB0C1234567\nnimporte quoi');
  assert.deepEqual(items.map((i) => [i.asin, i.cost]), [['B08N5WRWNW', 12.99], ['B07XJ8C8F5', 8.5], ['B0C1234567', null]]);
  assert.equal(skipped.length, 1);
});

const base = {
  restrictions: { status: 'allowed' },
  salePrice: 30,
  offers: { fbaOfferCount: 3, amazonOnListing: false },
  salesRank: { rank: 5000, category: 'Jouets' },
  profit: { profit: 8, roi: 0.6 },
};

test('verdict : bon produit → ACHETER', () => {
  assert.equal(decide(base).verdict, VERDICT.BUY);
});

test('verdict : approbation requise → PASSER', () => {
  const r = decide({ ...base, restrictions: { status: 'approval_required', message: 'marque' } });
  assert.equal(r.verdict, VERDICT.SKIP);
});

test('verdict : ROI trop bas → PASSER', () => {
  assert.equal(decide({ ...base, profit: { profit: 5, roi: 0.1 } }).verdict, VERDICT.SKIP);
});

test('verdict : Amazon sur la fiche → À VÉRIFIER', () => {
  assert.equal(decide({ ...base, offers: { fbaOfferCount: 2, amazonOnListing: true } }).verdict, VERDICT.CHECK);
});

test('verdict : sans prix d\'achat → À VÉRIFIER, pas ACHETER', () => {
  assert.equal(decide({ ...base, profit: null }).verdict, VERDICT.CHECK);
});

test('verdict : sans prix de vente → PASSER', () => {
  assert.equal(decide({ ...base, salePrice: null, profit: null }).verdict, VERDICT.SKIP);
});

test('codes-barres : UPC, EAN, zéro perdu par Excel, notation scientifique refusée', () => {
  assert.equal(normalizeUpc('062911234567'), '062911234567');
  assert.equal(normalizeUpc('62911234567'), '062911234567');
  assert.equal(normalizeUpc('0629112345678'), '0629112345678');
  assert.equal(normalizeUpc('062911234567.0'), '062911234567');
  assert.equal(normalizeUpc('6.29112E+11'), null);
  assert.equal(normalizeUpc('abc'), null);
});

test('liste de prix fournisseur (code-barres sans ASIN)', () => {
  const { items, skipped } = rowsFromCsv('UPC;Description;Prix\n062911234567;Savon;3,50\n;Vide;1\n');
  assert.equal(items.length, 1);
  assert.equal(items[0].asin, null);
  assert.equal(items[0].upc, '062911234567');
  assert.equal(items[0].cost, 3.5);
  assert.equal(skipped.length, 1);
});

test('texte collé avec en-têtes (Google Sheets)', () => {
  assert.equal(hasHeaderRow('ASIN\tCost\nB08N5WRWNW\t5'), true);
  assert.equal(hasHeaderRow('B08N5WRWNW 5'), false);
  const { items } = rowsFromCsv('ASIN\tTitle\tCost Price\nB08N5WRWNW\tJouet\t5,25\n');
  assert.equal(items[0].cost, 5.25);
});

test('montants : milliers, devises, négatifs', () => {
  assert.equal(parseMoney('1,299'), 1299);
  assert.equal(parseMoney('$1,299.00'), 1299);
  assert.equal(parseMoney('C$12.99'), 12.99);
  assert.equal(parseMoney('1 299,99 $'), 1299.99);
  assert.equal(parseMoney('12,99 €'), null);
  assert.equal(parseMoney('USD 12'), null);
  assert.equal(parseMoney('-3'), -3);
});

test('CSV : en-têtes français naturels', () => {
  const r = rowsFromCsv("ASIN;Prix de vente;Prix d'achat\nB000000001;29,99;9,99");
  assert.equal(r.items[0].cost, 9.99);
  assert.equal(r.items[0].salePrice, 29.99);
  const r2 = rowsFromCsv('ASIN;Prix;Prix fournisseur\nB000000001;29,99;9,99');
  assert.equal(r2.items[0].cost, 9.99);
});

test('CSV : guillemet dans un titre (12" long) ne mange pas la suite', () => {
  const r = rowsFromCsv('ASIN,Title,Cost\nB000000001,Ruler 12" long,5.00\nB000000002,Pen,1.00');
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].cost, 5);
});

test('CSV : virgule décimale avec séparateur virgule → ligne ignorée, jamais 12 $', () => {
  const r = rowsFromCsv('ASIN,Coût\nB08N5WRWNW,12,99');
  assert.equal(r.items.length, 0);
  assert.equal(r.skipped.length, 1);
});

test('CSV : coût négatif ignoré, numéros de ligne réels', () => {
  const r = rowsFromCsv('ASIN,Cost\n\nB000000001,-3\nBAD,2');
  assert.deepEqual(r.skipped.map((x) => x.line), [3, 4]);
});

test('liste collée : formats variés', () => {
  const { items, skipped } = parsePastedList('B08N5WRWNW, 12,99\nB08N5WRWNW 1 299,99\nB08N5WRWNW 12.99 3\nB08N5WRWNW -3\nB08N5WRWNW 12 USD');
  assert.deepEqual(items.map((i) => i.cost), [12.99, 1299.99, 12.99]);
  assert.equal(skipped.length, 2);
});

test("verdict : code-barres à plusieurs fiches et pas de Buy Box → À VÉRIFIER", () => {
  assert.equal(decide({ ...base, candidates: 2, asin: 'B0A', altAsins: ['B0B'] }).verdict, VERDICT.CHECK);
  assert.equal(decide({ ...base, salePriceSource: 'plus bas FBA' }).verdict, VERDICT.CHECK);
  assert.equal(decide({ ...base, offers: { fbaOfferCount: 3, amazonOnListing: null } }).verdict, VERDICT.CHECK);
});

test('profit : taxe sur les frais Amazon si la facture en montre (option)', () => {
  const p = computeProfit({ salePrice: 30, amazonFees: 10, buyCost: 10, settings: { feeTaxCharged: true } });
  assert.equal(p.feeTax, 1.5);
  const reg = computeProfit({ salePrice: 30, amazonFees: 10, buyCost: 10, settings: { feeTaxCharged: true, taxRegistered: true } });
  assert.equal(reg.feeTax, 0);
  const max = maxBuyCost({ salePrice: 30, amazonFees: 10, settings: { feeTaxCharged: true }, minRoi: 0.3, minProfit: 0 });
  const at = computeProfit({ salePrice: 30, amazonFees: 10, buyCost: max, settings: { feeTaxCharged: true } });
  assert.ok(at.roi >= 0.299);
});

test('CSV : colonnes de la feuille Google Sheets de SAS', () => {
  const csv = 'Export Date,ASIN,Quantity,Source URL,Tags,All Notes,Estimated Sales,Cost Price,Sale Price\n2026-11-03,B08N5WRWNW,4,https://www.walmart.ca/p/1,jouet,à vérifier,>120,9.97,24.99\n';
  const { items } = rowsFromCsv(csv);
  assert.equal(items[0].cost, 9.97);
  assert.equal(items[0].salePrice, 24.99);
  assert.equal(items[0].quantity, 4);
  assert.equal(items[0].estSales, 120);
  assert.equal(items[0].source, 'https://www.walmart.ca/p/1');
  assert.equal(items[0].notes, 'à vérifier');
});

test('profit : non inscrit, taxe sur préparation, envoi et entreposage', () => {
  const s = { prepCost: 0.25, inboundCost: 0.3, storageCost: 0.06 };
  const p = computeProfit({ salePrice: 24.99, amazonFees: 10.33, buyCost: 8, settings: s });
  assert.equal(p.serviceTax, 0.09);
  assert.equal(p.landedCost, 9.83); // 8 + 1,20 + 0,25 + 0,30 + taxe sur 0,55
  assert.equal(p.profit, 4.76);
  const reg = computeProfit({ salePrice: 24.99, amazonFees: 10.33, buyCost: 8, settings: { ...s, taxRegistered: true } });
  assert.equal(reg.serviceTax, 0);
  assert.equal(reg.profit, 6.05);
});
