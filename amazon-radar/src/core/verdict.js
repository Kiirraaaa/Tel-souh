// Règles de décision : ACHETER / À VÉRIFIER / PASSER.
// Les seuils viennent des réglages (modifiables dans l'app).

export const DEFAULT_CRITERIA = {
  minRoi: 0.3, // 30 %
  minProfit: 4, // $ par unité
  maxFbaOffers: 10, // au-delà, la Buy Box se partage trop
  maxSalesRank: 100000, // rang des ventes dans la catégorie principale (à ajuster selon la catégorie)
  avoidAmazonOnListing: true,
};

const $ = (n) => `${n.toFixed(2).replace('.', ',')} $`;

export const VERDICT = { BUY: 'ACHETER', CHECK: 'À VÉRIFIER', SKIP: 'PASSER' };

/**
 * @param {object} a  Résultat d'analyse (voir services/analyzer.js)
 * @param {object} criteria
 * @returns {{ verdict: string, reasons: {level: 'bloquant'|'attention'|'ok', text: string}[] }}
 */
export function decide(a, criteria = DEFAULT_CRITERIA) {
  const c = { ...DEFAULT_CRITERIA, ...criteria };
  const reasons = [];
  const block = (text) => reasons.push({ level: 'bloquant', text });
  const warn = (text) => reasons.push({ level: 'attention', text });
  const ok = (text) => reasons.push({ level: 'ok', text });

  // 1. Ai-je le droit de vendre ce produit ?
  const r = a.restrictions;
  if (!r || r.status === 'unknown') warn('Admissibilité inconnue : vérifie dans Seller Central (« Ajouter un produit »).');
  else if (r.status === 'not_eligible') block(`Vente impossible : ${r.message || 'non admissible'}.`);
  else if (r.status === 'approval_required') block(`Approbation requise (produit ou marque restreint) : ${r.message || 'demande à faire dans Seller Central'}.`);
  else if (r.status === 'asin_not_found') block('ASIN introuvable sur ce marketplace.');
  else ok('Tu peux vendre ce produit.');

  // 2. Prix de vente connu ?
  if (a.salePrice == null) block("Pas de prix de vente (aucune offre active) : impossible d'estimer le profit.");
  else if (a.salePriceSource === 'plus bas FBA') warn("Pas de Buy Box en ce moment : le prix utilisé est l'offre FBA la plus basse. Vérifie l'historique dans Keepa.");

  if (a.salePriceSource === 'fichier' && a.offers?.buyBoxPrice != null && a.salePrice > 0 && Math.abs(a.offers.buyBoxPrice - a.salePrice) / a.salePrice > 0.1) {
    warn(`Le prix de vente de ton fichier (${$(a.salePrice)}) diffère de la Buy Box actuelle (${$(a.offers.buyBoxPrice)}) de plus de 10 %.`);
  }

  // Ta part des ventes : n'achète pas plus d'un mois de ta part.
  if (a.fairShare != null && a.quantity != null && a.quantity > Math.max(1, a.fairShare)) {
    warn(`Tu prévois ${a.quantity} unités, mais ta part est d'environ ${String(a.fairShare).replace('.', ',')} ventes par mois.`);
  }

  // Code-barres partagé par plusieurs fiches
  if (a.candidates > 1) warn(`Ce code-barres correspond à ${a.candidates} fiches (${[a.asin, ...(a.altAsins ?? [])].join(', ')}) : vérifie que c'est le même produit (quantité par paquet, marque).`);

  // 3. Rentabilité
  const p = a.profit;
  if (!p) {
    if (a.salePrice != null) warn("Profit non calculé : ajoute ton prix d'achat.");
  } else {
    if (p.profit < c.minProfit) block(`Profit ${$(p.profit)} < minimum ${$(c.minProfit)}.`);
    else ok(`Profit ${$(p.profit)} par unité.`);
    if (p.roi == null || p.roi < c.minRoi) block(`ROI ${p.roi == null ? '—' : Math.round(p.roi * 100) + ' %'} < minimum ${Math.round(c.minRoi * 100)} %.`);
    else ok(`ROI ${Math.round(p.roi * 100)} %.`);
  }

  // 4. Concurrence
  const o = a.offers;
  if (o) {
    if (c.avoidAmazonOnListing && o.amazonOnListing) warn('Amazon vend lui-même ce produit : Buy Box difficile à obtenir.');
    if (c.avoidAmazonOnListing && o.amazonOnListing === null) warn("Impossible de savoir si Amazon vend ce produit (plus de 20 offres) : regarde dans SAS.");
    if (o.fbaOfferCount != null && o.fbaOfferCount > c.maxFbaOffers) warn(`${o.fbaOfferCount} vendeurs FBA (max conseillé ${c.maxFbaOffers}).`);
    if (o.fbaOfferCount === 0 && !o.amazonOnListing) ok('Aucun vendeur FBA : opportunité, mais vérifie pourquoi.');
  } else {
    warn('Offres concurrentes inconnues.');
  }

  // 5. Vitesse de vente (rang des ventes)
  if (a.salesRank?.rank != null) {
    if (a.salesRank.rank > c.maxSalesRank) warn(`Rang des ventes ${a.salesRank.rank.toLocaleString('fr-CA')} (${a.salesRank.category || 'catégorie'}) : ventes probablement lentes.`);
    else ok(`Rang des ventes ${a.salesRank.rank.toLocaleString('fr-CA')} (${a.salesRank.category || 'catégorie'}).`);
  } else {
    warn('Rang des ventes inconnu : regarde Keepa dans SAS.');
  }

  // Toujours rappeler ce que l'API ne voit pas.
  warn('À vérifier dans SAS : historique de prix (Keepa 90 jours), alertes PI, matières dangereuses.');

  const hasBlock = reasons.some((x) => x.level === 'bloquant');
  const realWarnings = reasons.filter((x) => x.level === 'attention').length - 1; // sans le rappel fixe
  const verdict = hasBlock ? VERDICT.SKIP : realWarnings > 0 ? VERDICT.CHECK : VERDICT.BUY;
  return { verdict, reasons };
}
