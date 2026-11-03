// Journal d'achats : ce que tu as acheté, où, à quel prix, avec quelle preuve
// (facture ou reçu), et où en est chaque lot (acheté → envoyé → en vente → vendu).
import { randomUUID } from 'node:crypto';
import { normalizeAsin } from '../core/csv.js';

export const STATUSES = ['acheté', 'préparé', 'envoyé', 'en vente', 'vendu', 'retourné/perdu'];
export const PROOFS = ['facture', 'reçu', 'aucune'];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Date du jour à l'heure de l'ordinateur (pas en UTC : un achat à 20 h reste le bon jour). */
export function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function validatePurchase(input, { partial = false } = {}) {
  const errors = [];
  const out = {};
  const has = (k) => input[k] !== undefined;

  if (!partial || has('asin')) {
    const asin = normalizeAsin(input.asin);
    if (!asin) errors.push('ASIN invalide');
    else out.asin = asin;
  }
  if (!partial || has('quantity')) {
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 100000) errors.push('Quantité invalide');
    else out.quantity = input.quantity;
  }
  if (!partial || has('unitCost')) {
    if (!isNum(input.unitCost) || input.unitCost < 0) errors.push("Coût unitaire invalide");
    else out.unitCost = input.unitCost;
  }
  if (has('expectedSalePrice')) {
    if (input.expectedSalePrice !== null && (!isNum(input.expectedSalePrice) || input.expectedSalePrice < 0)) errors.push('Prix de vente prévu invalide');
    else out.expectedSalePrice = input.expectedSalePrice;
  }
  if (has('expectedProfit')) {
    if (input.expectedProfit !== null && !isNum(input.expectedProfit)) errors.push('Profit prévu invalide');
    else out.expectedProfit = input.expectedProfit;
  }
  if (!partial || has('proof')) {
    const proof = input.proof ?? 'aucune';
    if (!PROOFS.includes(proof)) errors.push('Preuve invalide');
    else out.proof = proof;
  }
  if (!partial || has('status')) {
    const status = input.status ?? 'acheté';
    if (!STATUSES.includes(status)) errors.push('Statut invalide');
    else out.status = status;
  }
  if (!partial || has('date')) {
    const date = input.date ?? localDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.push('Date invalide (AAAA-MM-JJ)');
    else out.date = date;
  }
  for (const k of ['supplier', 'title', 'notes']) {
    if (has(k)) {
      if (input[k] !== null && typeof input[k] !== 'string') errors.push(`${k} invalide`);
      else out[k] = input[k] === null ? null : input[k].slice(0, 500);
    }
  }
  return { value: out, errors };
}

export function createPurchase(input) {
  const { value, errors } = validatePurchase(input);
  if (errors.length) return { errors };
  return {
    purchase: {
      id: randomUUID(),
      supplier: null,
      title: null,
      notes: null,
      expectedSalePrice: null,
      expectedProfit: null,
      ...value,
      createdAt: new Date().toISOString(),
    },
  };
}

/**
 * Totaux pour le tableau de bord.
 * @param {number} [taxRate=0]  taxe non récupérable sur les achats (0 si inscrit TPS/TVQ)
 */
export function summarize(purchases, taxRate = 0) {
  const total = { units: 0, invested: 0, expectedProfit: 0, withoutInvoice: 0, byStatus: {}, taxIncluded: taxRate > 0 };
  for (const p of purchases) {
    total.units += p.quantity;
    total.invested += p.quantity * p.unitCost * (1 + taxRate);
    if (isNum(p.expectedProfit)) total.expectedProfit += p.quantity * p.expectedProfit;
    if (p.proof !== 'facture') total.withoutInvoice += p.quantity;
    total.byStatus[p.status] = (total.byStatus[p.status] ?? 0) + p.quantity;
  }
  total.invested = Math.round(total.invested * 100) / 100;
  total.expectedProfit = Math.round(total.expectedProfit * 100) / 100;
  return total;
}
