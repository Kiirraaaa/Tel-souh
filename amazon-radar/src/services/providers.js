// Deux sources de données avec la même interface :
// - SpApiProvider : les vraies données de ton compte Seller Central.
// - DemoProvider  : des données inventées (clairement marquées « DÉMO ») pour
//   essayer l'app avant d'avoir tes accès SP-API.
import { SpApiClient } from '../spapi/client.js';
import * as op from '../spapi/operations.js';
import { identifierType } from '../core/csv.js';

export class SpApiProvider {
  constructor(config, client) {
    this.mode = 'live';
    this.mp = config.marketplace;
    this.sellerId = config.creds.sellerId;
    this.client = client ?? new SpApiClient({ creds: config.creds, host: config.marketplace.host });
  }

  restrictions(asin) {
    if (!this.sellerId) return Promise.resolve({ status: 'unknown', message: 'SELLER_ID manquant dans .env', link: null });
    return op.getRestrictions(this.client, { asin, sellerId: this.sellerId, marketplaceId: this.mp.id });
  }

  catalog(asin) {
    return op.getCatalogItem(this.client, { asin, marketplaceId: this.mp.id });
  }

  offers(asin) {
    return op.getItemOffers(this.client, { asin, marketplaceId: this.mp.id, amazonSellerId: this.mp.amazonSellerId });
  }

  fees(asin, price) {
    return op.getFeesEstimate(this.client, { asin, marketplaceId: this.mp.id, currency: this.mp.currency, price });
  }

  /** Offres de plusieurs ASIN, par lots de 20. Un lot en erreur est simplement absent du résultat. */
  async offersMany(asins) {
    const out = new Map();
    for (let i = 0; i < asins.length; i += 20) {
      const batch = asins.slice(i, i + 20);
      try {
        const res = await op.getItemOffersBatch(this.client, { asins: batch, marketplaceId: this.mp.id, amazonSellerId: this.mp.amazonSellerId });
        for (const [k, v] of res) out.set(k, v);
      } catch {
        // l'analyse retombera sur getItemOffers produit par produit
      }
    }
    return out;
  }

  /** Frais de plusieurs couples (ASIN, prix), par lots de 20. Clé « ASIN|prix ». */
  async feesMany(pairs) {
    const out = new Map();
    for (let i = 0; i < pairs.length; i += 20) {
      const batch = pairs.slice(i, i + 20);
      try {
        const res = await op.getFeesEstimatesBatch(this.client, { items: batch, marketplaceId: this.mp.id, currency: this.mp.currency });
        for (const [k, v] of res) out.set(k, v);
      } catch {
        // retombera sur getMyFeesEstimateForASIN
      }
    }
    return out;
  }

  /**
   * codes-barres → ASIN candidats, par lots de 20 du même type.
   * Un lot en erreur n'arrête pas les autres : ses codes sont listés dans `failed`.
   * @returns {Promise<{found: Map<string, {asin:string,title:string|null}[]>, failed: {code:string, error:string}[]}>}
   */
  async resolveCodes(codes) {
    const out = new Map();
    const failed = [];
    const byType = new Map();
    for (const c of codes) {
      const t = identifierType(c);
      if (!byType.has(t)) byType.set(t, []);
      byType.get(t).push(c);
    }
    for (const [type, list] of byType) {
      for (let i = 0; i < list.length; i += 20) {
        const batch = list.slice(i, i + 20);
        try {
          const found = await op.searchCatalogByIdentifiers(this.client, { codes: batch, type, marketplaceId: this.mp.id });
          for (const c of batch) {
            const hit = found.get(c.replace(/^0+/, ''));
            if (hit?.length) out.set(c, hit);
          }
        } catch (err) {
          for (const c of batch) failed.push({ code: c, error: err.message });
        }
      }
    }
    return { found: out, failed };
  }

  async inventory() {
    const all = [];
    let nextToken;
    do {
      const page = await op.getInventorySummaries(this.client, { marketplaceId: this.mp.id, nextToken });
      all.push(...page.items);
      nextToken = page.nextToken;
    } while (nextToken);
    return all;
  }

  async check() {
    const mps = await op.getMarketplaceParticipations(this.client);
    return { ok: true, marketplaces: mps };
  }
}

// Petite fonction de hachage pour que la démo donne toujours les mêmes chiffres pour un ASIN.
function seeded(asin) {
  let h = 2166136261;
  for (const ch of asin) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

export class DemoProvider {
  constructor() {
    this.mode = 'demo';
  }

  async restrictions(asin) {
    const r = seeded(asin)();
    if (r < 0.15) return { status: 'approval_required', message: 'DÉMO : marque restreinte, approbation requise', link: null };
    return { status: 'allowed', message: null, link: null };
  }

  async catalog(asin) {
    const rnd = seeded(asin + 'c');
    const cats = ['Jouets et jeux', 'Maison', 'Beauté', 'Sports et plein air', 'Bureau'];
    return {
      title: `DÉMO – Produit ${asin}`,
      brand: 'Marque Démo',
      image: null,
      salesRank: { rank: Math.round(500 + rnd() * 150000), category: cats[Math.floor(rnd() * cats.length)] },
      packageWeight: { value: Math.round((0.2 + rnd() * 2) * 100) / 100, unit: 'pounds' },
    };
  }

  async offers(asin) {
    const rnd = seeded(asin + 'o');
    const price = Math.round((15 + rnd() * 50) * 100) / 100;
    return {
      buyBoxPrice: price,
      lowestFbaPrice: price,
      fbaOfferCount: Math.floor(rnd() * 14),
      fbmOfferCount: Math.floor(rnd() * 5),
      totalOfferCount: null,
      amazonOnListing: rnd() < 0.2,
      buyBoxWinnerIsFba: true,
      salesRankings: [],
    };
  }

  async fees(asin, price) {
    // Approximation grossière pour la démo : 15 % de commission + frais FBA fixes.
    const fba = 5.5 + seeded(asin + 'f')() * 2;
    const referral = Math.max(0.4, price * 0.15);
    return {
      total: Math.round((referral + fba) * 100) / 100,
      details: [
        { type: 'ReferralFee', amount: Math.round(referral * 100) / 100 },
        { type: 'FBAFees', amount: Math.round(fba * 100) / 100 },
      ],
      error: null,
    };
  }

  async resolveCodes(codes) {
    // Démo : 80 % des codes « trouvés », avec un ASIN inventé stable.
    const out = new Map();
    for (const c of codes) {
      const rnd = seeded(c);
      if (rnd() < 0.8) {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789';
        let asin = 'B0';
        for (let i = 0; i < 8; i++) asin += chars[Math.floor(rnd() * chars.length)];
        const list = [{ asin, title: `DÉMO – Produit du code ${c}` }];
        if (rnd() < 0.2) list.push({ asin: asin.slice(0, 9) + 'Z', title: `DÉMO – Paquet de 6 (code ${c})` });
        out.set(c, list);
      }
    }
    return { found: out, failed: [] };
  }

  async inventory() {
    return [];
  }

  async check() {
    return { ok: true, marketplaces: [], demo: true };
  }
}
