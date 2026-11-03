// Réglages par défaut (modifiables dans l'onglet « Réglages » de l'app).
import { DEFAULT_CRITERIA } from './core/verdict.js';
import { QC_TAX_RATE } from './core/profit.js';

export const DEFAULT_SETTINGS = {
  costs: {
    taxRegistered: false, // inscrit TPS/TVQ ? Si oui, les taxes payées sont récupérables.
    taxRate: QC_TAX_RATE,
    purchaseTaxable: true,
    feeTaxCharged: false, // à activer si ta facture Amazon montre de la TPS/TVQ sur les frais
    // Depuis 2026, chaque unité doit porter une étiquette FNSKU posée par toi
    // (Amazon a cessé la préparation au Canada le 1er juillet 2026).
    prepCost: 0.25, // étiquette FNSKU + sac, fait toi-même (centre de prép à Montréal : ~0,80-1,25 $)
    inboundCost: 0.5, // part de l'envoi UPS vers l'entrepôt Amazon (Ontario), par unité
    storageCost: 0.15, // entreposage FBA prévu, par unité (plus cher d'octobre à décembre)
    otherCost: 0, // réserve pour retours, etc.
  },
  criteria: { ...DEFAULT_CRITERIA },
};

const num = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/** Fusionne et valide des réglages reçus de l'interface. */
export function mergeSettings(current, patch) {
  const next = structuredClone(current);
  const errors = [];
  const c = patch?.costs ?? {};
  const k = patch?.criteria ?? {};
  for (const key of ['prepCost', 'inboundCost', 'storageCost', 'otherCost']) {
    if (c[key] === undefined) continue;
    if (num(c[key], 0, 1000)) next.costs[key] = c[key];
    else errors.push(`${key} invalide`);
  }
  if (c.taxRate !== undefined) (num(c.taxRate, 0, 0.3) ? (next.costs.taxRate = c.taxRate) : errors.push('taxRate invalide'));
  for (const key of ['taxRegistered', 'purchaseTaxable', 'feeTaxCharged']) {
    if (c[key] !== undefined) (typeof c[key] === 'boolean' ? (next.costs[key] = c[key]) : errors.push(`${key} invalide`));
  }
  if (k.minRoi !== undefined) (num(k.minRoi, 0, 10) ? (next.criteria.minRoi = k.minRoi) : errors.push('minRoi invalide'));
  if (k.minProfit !== undefined) (num(k.minProfit, 0, 10000) ? (next.criteria.minProfit = k.minProfit) : errors.push('minProfit invalide'));
  if (k.maxFbaOffers !== undefined) (num(k.maxFbaOffers, 0, 1000) ? (next.criteria.maxFbaOffers = Math.round(k.maxFbaOffers)) : errors.push('maxFbaOffers invalide'));
  if (k.maxSalesRank !== undefined) (num(k.maxSalesRank, 1, 100000000) ? (next.criteria.maxSalesRank = Math.round(k.maxSalesRank)) : errors.push('maxSalesRank invalide'));
  if (k.avoidAmazonOnListing !== undefined) (typeof k.avoidAmazonOnListing === 'boolean' ? (next.criteria.avoidAmazonOnListing = k.avoidAmazonOnListing) : errors.push('avoidAmazonOnListing invalide'));
  return { settings: next, errors };
}

/** Complète un fichier de réglages ancien avec les valeurs par défaut récentes. */
export function withDefaults(saved) {
  return {
    costs: { ...DEFAULT_SETTINGS.costs, ...(saved?.costs ?? {}) },
    criteria: { ...DEFAULT_SETTINGS.criteria, ...(saved?.criteria ?? {}) },
  };
}
