// Appels SP-API utilisés par l'app, avec leurs limites de débit documentées
// et la transformation des réponses en objets simples.

const L = {
  offersBatch: { rate: 0.1, burst: 1 }, // Product Pricing API v0 getItemOffersBatch (20 ASIN par appel)
  feesBatch: { rate: 0.5, burst: 1 }, // Product Fees API v0 getMyFeesEstimates (20 estimations par appel)
  restrictions: { rate: 5, burst: 10 }, // Listings Restrictions API 2021-08-01
  catalog: { rate: 2, burst: 2 }, // Catalog Items API 2022-04-01
  offers: { rate: 0.5, burst: 1 }, // Product Pricing API v0 getItemOffers
  fees: { rate: 1, burst: 2 }, // Product Fees API v0 getMyFeesEstimateForASIN
  inventory: { rate: 2, burst: 2 }, // FBA Inventory API v1
  participations: { rate: 0.016, burst: 15 }, // Sellers API getMarketplaceParticipations
};

/** Ce compte peut-il vendre cet ASIN (neuf) ? */
export async function getRestrictions(client, { asin, sellerId, marketplaceId }) {
  const json = await client.request({
    operation: 'getListingsRestrictions',
    method: 'GET',
    path: '/listings/2021-08-01/restrictions',
    query: { asin, sellerId, marketplaceIds: marketplaceId, conditionType: 'new_new', reasonLocale: 'fr_CA' },
    limit: L.restrictions,
  });
  return parseRestrictions(json);
}

export function parseRestrictions(json) {
  const list = json?.restrictions ?? [];
  if (list.length === 0) return { status: 'allowed', message: null, link: null };
  const reason = list.flatMap((r) => r.reasons ?? [])[0];
  const code = reason?.reasonCode;
  const status =
    code === 'APPROVAL_REQUIRED' ? 'approval_required' : code === 'ASIN_NOT_FOUND' ? 'asin_not_found' : code === 'NOT_ELIGIBLE' ? 'not_eligible' : 'approval_required';
  const link = reason?.links?.[0]?.resource ?? null;
  return { status, message: reason?.message ?? null, link };
}

/** Titre, marque, image, rang des ventes, dimensions. */
export async function getCatalogItem(client, { asin, marketplaceId }) {
  const json = await client.request({
    operation: 'getCatalogItem',
    method: 'GET',
    path: `/catalog/2022-04-01/items/${encodeURIComponent(asin)}`,
    query: { marketplaceIds: marketplaceId, includedData: 'summaries,salesRanks,images,dimensions' },
    limit: L.catalog,
  });
  return parseCatalogItem(json, marketplaceId);
}

export function parseCatalogItem(json, marketplaceId) {
  const forMp = (arr) => (arr ?? []).find((x) => x.marketplaceId === marketplaceId) ?? (arr ?? [])[0];
  const summary = forMp(json?.summaries);
  const ranks = forMp(json?.salesRanks);
  const images = forMp(json?.images)?.images ?? [];
  const main = images.find((i) => i.variant === 'MAIN') ?? images[0];
  // Rang principal (catégorie d'affichage) en priorité, sinon la sous-catégorie.
  const top = ranks?.displayGroupRanks?.[0] ?? ranks?.classificationRanks?.[0];
  const dims = forMp(json?.dimensions)?.package;
  return {
    title: summary?.itemName ?? null,
    brand: summary?.brand ?? summary?.brandName ?? null,
    image: main?.link ?? null,
    salesRank: top ? { rank: top.rank, category: top.title ?? null } : null,
    packageWeight: dims?.weight ? { value: dims.weight.value, unit: dims.weight.unit } : null,
  };
}

/**
 * Trouve les ASIN à partir de codes-barres (liste de prix d'un fournisseur).
 * Jusqu'à 20 codes du même type par appel ; suit la pagination, car un code peut
 * correspondre à plusieurs ASIN (unité, paquet de 6, fiche en double…).
 * @returns {Promise<Map<string, {asin: string, title: string|null}[]>>} code (sans zéros de tête) → candidats
 */
export async function searchCatalogByIdentifiers(client, { codes, type, marketplaceId, maxPages = 10 }) {
  const map = new Map();
  let pageToken;
  for (let page = 0; page < maxPages; page++) {
    const json = await client.request({
      operation: 'searchCatalogItems',
      method: 'GET',
      path: '/catalog/2022-04-01/items',
      query: { identifiers: codes.join(','), identifiersType: type, marketplaceIds: marketplaceId, includedData: 'identifiers,summaries', pageSize: 20, pageToken },
      limit: L.catalog,
    });
    mergeCandidates(map, parseIdentifierSearch(json, marketplaceId));
    pageToken = json?.pagination?.nextToken;
    if (!pageToken) break;
  }
  return map;
}

function mergeCandidates(into, from) {
  for (const [code, list] of from) {
    const cur = into.get(code) ?? [];
    for (const c of list) if (!cur.some((x) => x.asin === c.asin)) cur.push(c);
    into.set(code, cur);
  }
}

export function parseIdentifierSearch(json, marketplaceId) {
  const map = new Map();
  for (const item of json?.items ?? []) {
    const summary = (item.summaries ?? []).find((x) => x.marketplaceId === marketplaceId) ?? item.summaries?.[0];
    const groups = (item.identifiers ?? []).filter((g) => !g.marketplaceId || g.marketplaceId === marketplaceId);
    const codes = new Set();
    for (const g of groups) for (const id of g.identifiers ?? []) codes.add(String(id.identifier).replace(/^0+/, ''));
    // Clé sans zéros de tête : un UPC « 0629… » et un EAN « 00629… » désignent le même produit.
    for (const code of codes) {
      const list = map.get(code) ?? [];
      if (!list.some((x) => x.asin === item.asin)) list.push({ asin: item.asin, title: summary?.itemName ?? null });
      map.set(code, list);
    }
  }
  return map;
}

/** Offres neuves : prix Buy Box, nombre de vendeurs FBA, Amazon présent ? */
export async function getItemOffers(client, { asin, marketplaceId, amazonSellerId }) {
  const json = await client.request({
    operation: 'getItemOffers',
    method: 'GET',
    path: `/products/pricing/v0/items/${encodeURIComponent(asin)}/offers`,
    query: { MarketplaceId: marketplaceId, ItemCondition: 'New' },
    limit: L.offers,
  });
  return parseItemOffers(json, amazonSellerId);
}

export function parseItemOffers(json, amazonSellerId) {
  const payload = json?.payload ?? {};
  const summary = payload.Summary ?? {};
  const offers = payload.Offers ?? [];
  const newBuyBox = (summary.BuyBoxPrices ?? []).find((b) => String(b.condition).toLowerCase() === 'new');
  const lowestFba = (summary.LowestPrices ?? []).find((l) => String(l.condition).toLowerCase() === 'new' && l.fulfillmentChannel === 'Amazon');
  const count = (channel) =>
    (summary.NumberOfOffers ?? [])
      .filter((n) => String(n.condition).toLowerCase() === 'new' && n.fulfillmentChannel === channel)
      .reduce((s, n) => s + (n.OfferCount ?? 0), 0);
  const winner = offers.find((o) => o.IsBuyBoxWinner);
  // Amazon ne renvoie que les 20 offres les moins chères : si Amazon n'y est pas et qu'il
  // existe d'autres offres, on ne sait pas (null) plutôt que d'affirmer « non ».
  const totalNew = summary.NumberOfOffers ? count('Amazon') + count('Merchant') : null;
  const amazonOnListing = offers.some((o) => o.SellerId === amazonSellerId) ? true : totalNew !== null && totalNew > offers.length ? null : false;
  const landed = (p) => (p?.LandedPrice?.Amount ?? (p?.ListingPrice?.Amount != null ? p.ListingPrice.Amount + (p.Shipping?.Amount ?? 0) : null));
  return {
    buyBoxPrice: landed(newBuyBox),
    lowestFbaPrice: landed(lowestFba),
    fbaOfferCount: summary.NumberOfOffers ? count('Amazon') : null,
    fbmOfferCount: summary.NumberOfOffers ? count('Merchant') : null,
    totalOfferCount: summary.TotalOfferCount ?? null,
    amazonOnListing,
    buyBoxWinnerIsFba: winner ? Boolean(winner.IsFulfilledByAmazon) : null,
    salesRankings: summary.SalesRankings ?? [],
  };
}

/**
 * Offres pour jusqu'à 20 ASIN en un appel (environ 4 fois plus rapide que getItemOffers un par un).
 * @returns {Promise<Map<string, {value: object|null, error: string|null}>>}
 */
export async function getItemOffersBatch(client, { asins, marketplaceId, amazonSellerId }) {
  const json = await client.request({
    operation: 'getItemOffersBatch',
    method: 'POST',
    path: '/batches/products/pricing/v0/itemOffers',
    body: {
      requests: asins.map((asin) => ({
        uri: `/products/pricing/v0/items/${encodeURIComponent(asin)}/offers`,
        method: 'GET',
        MarketplaceId: marketplaceId,
        ItemCondition: 'New',
      })),
    },
    limit: L.offersBatch,
  });
  return parseItemOffersBatch(json, asins, amazonSellerId);
}

export function parseItemOffersBatch(json, asins, amazonSellerId) {
  const out = new Map();
  const responses = json?.responses ?? [];
  responses.forEach((r, i) => {
    const asin = r?.request?.Asin ?? r?.body?.payload?.ASIN ?? asins[i];
    if (!asin) return;
    const code = r?.status?.statusCode;
    if (code && (code < 200 || code >= 300)) {
      const msg = r?.body?.errors?.[0]?.message || r?.status?.reasonPhrase || `erreur ${code}`;
      // 429 ou erreur serveur dans le lot : on redemandera ce produit seul.
      out.set(asin, { value: null, error: `getItemOffersBatch : ${msg}`, retry: code === 429 || code >= 500 });
    } else {
      out.set(asin, { value: parseItemOffers(r?.body, amazonSellerId), error: null });
    }
  });
  return out;
}

/**
 * Frais pour jusqu'à 20 couples (ASIN, prix) en un appel.
 * @returns {Promise<Map<string, {value: object|null, error: string|null}>>} clé « ASIN|prix »
 */
export async function getFeesEstimatesBatch(client, { items, marketplaceId, currency, fba = true }) {
  const json = await client.request({
    operation: 'getMyFeesEstimates',
    method: 'POST',
    path: '/products/fees/v0/feesEstimate',
    body: items.map(({ asin, price }) => ({
      IdType: 'ASIN',
      IdValue: asin,
      FeesEstimateRequest: {
        MarketplaceId: marketplaceId,
        IsAmazonFulfilled: fba,
        PriceToEstimateFees: {
          ListingPrice: { CurrencyCode: currency, Amount: price },
          Shipping: { CurrencyCode: currency, Amount: 0 },
        },
        Identifier: `${asin}|${price}`,
      },
    })),
    limit: L.feesBatch,
  });
  return parseFeesEstimatesBatch(json, items);
}

export function parseFeesEstimatesBatch(json, items) {
  const out = new Map();
  const list = Array.isArray(json) ? json : json?.payload ?? [];
  list.forEach((result, i) => {
    const id = result?.FeesIdentifier;
    const key =
      id?.SellerInputIdentifier ??
      (id?.IdValue != null && id?.PriceToEstimateFees?.ListingPrice?.Amount != null ? `${id.IdValue}|${id.PriceToEstimateFees.ListingPrice.Amount}` : null) ??
      (items[i] ? `${items[i].asin}|${items[i].price}` : null);
    if (!key) return;
    const parsed = parseFeesEstimate({ payload: { FeesEstimateResult: result } });
    out.set(key, parsed.error ? { value: null, error: `Frais : ${parsed.error}` } : { value: parsed, error: null });
  });
  return out;
}

/** Estimation des frais Amazon (vente + FBA) à un prix donné. */
export async function getFeesEstimate(client, { asin, marketplaceId, currency, price, fba = true }) {
  const json = await client.request({
    operation: 'getMyFeesEstimateForASIN',
    method: 'POST',
    path: `/products/fees/v0/items/${encodeURIComponent(asin)}/feesEstimate`,
    body: {
      FeesEstimateRequest: {
        MarketplaceId: marketplaceId,
        IsAmazonFulfilled: fba,
        PriceToEstimateFees: {
          ListingPrice: { CurrencyCode: currency, Amount: price },
          Shipping: { CurrencyCode: currency, Amount: 0 },
        },
        Identifier: `${asin}-${price}`,
      },
    },
    limit: L.fees,
  });
  return parseFeesEstimate(json);
}

export function parseFeesEstimate(json) {
  const result = json?.payload?.FeesEstimateResult;
  if (!result || result.Status !== 'Success') {
    const msg = result?.Error?.Message || 'estimation des frais indisponible';
    return { total: null, details: [], error: msg };
  }
  const est = result.FeesEstimate;
  const details = (est.FeeDetailList ?? []).map((f) => ({
    type: f.FeeType,
    amount: f.FinalFee?.Amount ?? f.FeeAmount?.Amount ?? 0,
  }));
  return { total: est.TotalFeesEstimate?.Amount ?? details.reduce((s, d) => s + d.amount, 0), details, error: null };
}

/** Inventaire FBA (pour plus tard : suivre ce qui est en stock chez Amazon). */
export async function getInventorySummaries(client, { marketplaceId, nextToken }) {
  const json = await client.request({
    operation: 'getInventorySummaries',
    method: 'GET',
    path: '/fba/inventory/v1/summaries',
    query: { details: true, granularityType: 'Marketplace', granularityId: marketplaceId, marketplaceIds: marketplaceId, nextToken },
    limit: L.inventory,
  });
  return {
    items: (json?.payload?.inventorySummaries ?? []).map((s) => ({
      asin: s.asin,
      sku: s.sellerSku,
      title: s.productName,
      fulfillable: s.inventoryDetails?.fulfillableQuantity ?? 0,
      inbound:
        (s.inventoryDetails?.inboundWorkingQuantity ?? 0) +
        (s.inventoryDetails?.inboundShippedQuantity ?? 0) +
        (s.inventoryDetails?.inboundReceivingQuantity ?? 0),
      total: s.totalQuantity ?? 0,
    })),
    nextToken: json?.pagination?.nextToken ?? null,
  };
}

/** Vérifie la connexion et trouve les marketplaces du compte. */
export async function getMarketplaceParticipations(client) {
  const json = await client.request({
    operation: 'getMarketplaceParticipations',
    method: 'GET',
    path: '/sellers/v1/marketplaceParticipations',
    limit: L.participations,
  });
  return (json?.payload ?? []).map((p) => ({
    id: p.marketplace?.id,
    name: p.marketplace?.name,
    country: p.marketplace?.countryCode,
    participating: p.participation?.isParticipating ?? false,
  }));
}
