// Analyse d'un produit : admissibilité, prix, concurrence, frais, profit, verdict.
import { computeProfit, maxBuyCost } from '../core/profit.js';
import { decide } from '../core/verdict.js';

const settle = async (fn) => {
  try {
    return { value: await fn(), error: null };
  } catch (err) {
    return { value: null, error: err.message };
  }
};

/**
 * @param {object} provider  SpApiProvider ou DemoProvider
 * @param {{asin:string, cost?:number|null, salePrice?:number|null, title?:string|null, source?:string|null, quantity?:number|null}} item
 * @param {object} settings  { costs: {...}, criteria: {...} }
 */
export async function analyzeItem(provider, item, settings, pre = {}) {
  const { asin } = item;
  const cached = pre.offers?.get(asin);
  const preOffers = cached && !cached.retry ? cached : null;
  const [restr, cat, off] = await Promise.all([
    settle(() => provider.restrictions(asin)),
    settle(() => provider.catalog(asin)),
    preOffers ?? settle(() => provider.offers(asin)),
  ]);

  const errors = [restr, cat, off].map((x) => x.error).filter(Boolean);
  errors.push(...(item.warnings ?? []));
  const offers = off.value;
  const salePrice = item.salePrice ?? offers?.buyBoxPrice ?? offers?.lowestFbaPrice ?? null;
  const salePriceSource = item.salePrice != null ? 'fichier' : offers?.buyBoxPrice != null ? 'Buy Box' : offers?.lowestFbaPrice != null ? 'plus bas FBA' : null;

  let fees = null;
  if (salePrice != null) {
    const preFees = pre.fees?.get(`${asin}|${salePrice}`);
    const f = preFees ?? (await settle(() => provider.fees(asin, salePrice)));
    if (f.error) errors.push(f.error);
    else if (f.value?.error) errors.push(`Frais : ${f.value.error}`);
    fees = f.value && f.value.total != null ? f.value : null;
  }

  const costs = settings.costs ?? {};
  const criteria = settings.criteria ?? {};
  let profit = null;
  let maxCost = null;
  if (salePrice != null && fees) {
    if (item.cost != null) {
      try {
        profit = computeProfit({ salePrice, amazonFees: fees.total, buyCost: item.cost, settings: costs });
      } catch (err) {
        errors.push(err.message); // une valeur invalide n'arrête que ce produit
      }
    }
    maxCost = maxBuyCost({ salePrice, amazonFees: fees.total, settings: costs, minRoi: criteria.minRoi, minProfit: criteria.minProfit });
  }

  const catalog = cat.value;
  const result = {
    asin,
    title: catalog?.title ?? item.title ?? null,
    brand: catalog?.brand ?? null,
    image: catalog?.image ?? null,
    salesRank: catalog?.salesRank ?? null,
    restrictions: restr.value ?? { status: 'unknown', message: restr.error, link: null },
    offers,
    salePrice,
    salePriceSource,
    fees,
    cost: item.cost ?? null,
    quantity: item.quantity ?? null,
    source: item.source ?? null,
    upc: item.upc ?? null,
    estSales: item.estSales ?? null,
    // Ta part des ventes par mois : ventes estimées ÷ (vendeurs FBA + toi).
    fairShare: item.estSales != null && offers?.fbaOfferCount != null ? Math.round((item.estSales / (offers.fbaOfferCount + 1)) * 10) / 10 : null,
    candidates: item.candidates ?? 1,
    altAsins: item.altAsins ?? [],
    profit,
    maxBuyCost: maxCost,
    errors,
    mode: provider.mode,
  };
  const { verdict, reasons } = decide(result, criteria);
  return { ...result, verdict, reasons };
}

/** Analyse une liste, quelques produits à la fois (les limites de débit font le reste). */
export async function analyzeMany(provider, items, settings, { concurrency = 3, onProgress } = {}) {
  // Avec le vrai compte, on demande d'abord les offres puis les frais par lots de 20 :
  // c'est l'appel le plus limité par Amazon. Ce qui manque est redemandé produit par produit.
  const pre = {};
  if (typeof provider.offersMany === 'function' && items.length > 1) {
    pre.offers = await provider.offersMany([...new Set(items.map((i) => i.asin))]);
    if (typeof provider.feesMany === 'function') {
      const pairs = [];
      const seen = new Set();
      for (const it of items) {
        const o = pre.offers.get(it.asin)?.value;
        const price = it.salePrice ?? o?.buyBoxPrice ?? o?.lowestFbaPrice ?? null;
        const key = `${it.asin}|${price}`;
        if (price != null && !seen.has(key)) {
          seen.add(key);
          pairs.push({ asin: it.asin, price });
        }
      }
      if (pairs.length) pre.fees = await provider.feesMany(pairs);
    }
  }
  const out = new Array(items.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await analyzeItem(provider, items[i], settings, pre);
      done++;
      onProgress?.(done, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}
