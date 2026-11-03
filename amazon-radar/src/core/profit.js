// Calcul du profit par unité pour un produit vendu sur Amazon (FBA ou FBM).
//
// Tous les montants sont dans la devise du marketplace (CAD pour amazon.ca).
// Le prix de vente est AVANT taxes : les taxes de vente payées par le client
// (TPS/TVQ/TVH) ne font pas partie du revenu du vendeur.
//
// Taxes québécoises (TPS 5 % + TVQ 9,975 % = 14,975 %) :
// - Achats d'inventaire : taxés. Si le vendeur est inscrit à la TPS/TVQ, il
//   récupère ces taxes (CTI/RTI) : ce n'est pas un coût. S'il n'est pas inscrit,
//   c'est un vrai coût, ajouté ici.
// - Frais Amazon par commande (commission, frais FBA) : pour un vendeur non
//   inscrit, Amazon perçoit les taxes sur la vente à sa place et ces frais sont
//   détaxés ; pour un vendeur inscrit, la taxe sur les frais est récupérable.
//   Dans les deux cas, ce n'est normalement pas un coût. Si ta facture Amazon
//   montre quand même des taxes sur les frais alors que tu n'es pas inscrit,
//   active `feeTaxCharged` : l'app les ajoute.
// - Taxes payées par l'acheteur sur la vente : jamais un revenu du vendeur.

export const QC_TAX_RATE = 0.14975; // 5 % TPS + 9,975 % TVQ

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * @param {object} p
 * @param {number} p.salePrice         Prix de vente prévu (prix Buy Box), avant taxes.
 * @param {number} p.amazonFees        Total des frais Amazon (vente + clôture + FBA) à ce prix.
 * @param {number} p.buyCost           Prix d'achat unitaire, avant taxes.
 * @param {object} [p.settings]
 * @param {boolean} [p.settings.taxRegistered=false]  Inscrit TPS/TVQ ?
 * @param {number}  [p.settings.taxRate=QC_TAX_RATE]
 * @param {boolean} [p.settings.purchaseTaxable=true] L'achat est-il taxé ? (ex. épicerie de base : non)
 * @param {number}  [p.settings.prepCost=0]           Préparation par unité (étiquette, sac, centre de prép).
 * @param {number}  [p.settings.inboundCost=0]        Envoi vers l'entrepôt Amazon, par unité.
 * @param {number}  [p.settings.storageCost=0]        Entreposage prévu, par unité.
 * @param {number}  [p.settings.otherCost=0]          Autres frais par unité (réserve retours, etc.).
 */
export function computeProfit({ salePrice, amazonFees, buyCost, settings = {} }) {
  const {
    taxRegistered = false,
    taxRate = QC_TAX_RATE,
    purchaseTaxable = true,
    prepCost = 0,
    inboundCost = 0,
    storageCost = 0,
    otherCost = 0,
    feeTaxCharged = false,
  } = settings;

  for (const [name, v] of Object.entries({ salePrice, amazonFees, buyCost })) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new TypeError(`${name} doit être un nombre positif (reçu : ${v})`);
    }
  }

  const purchaseTax = taxRegistered || !purchaseTaxable ? 0 : buyCost * taxRate;
  const feeTax = feeTaxCharged && !taxRegistered ? amazonFees * taxRate : 0;
  const landedCost = buyCost + purchaseTax + prepCost + inboundCost; // argent sorti pour avoir l'unité chez Amazon
  const totalCosts = landedCost + amazonFees + feeTax + storageCost + otherCost;
  const profit = salePrice - totalCosts;
  const investment = landedCost; // base du ROI : ce que tu immobilises
  const roi = investment > 0 ? profit / investment : null;
  const margin = salePrice > 0 ? profit / salePrice : null;

  return {
    salePrice: round2(salePrice),
    amazonFees: round2(amazonFees),
    buyCost: round2(buyCost),
    purchaseTax: round2(purchaseTax),
    feeTax: round2(feeTax),
    prepCost: round2(prepCost),
    inboundCost: round2(inboundCost),
    storageCost: round2(storageCost),
    otherCost: round2(otherCost),
    landedCost: round2(landedCost),
    profit: round2(profit),
    roi: roi === null ? null : Math.round(roi * 1000) / 1000,
    margin: margin === null ? null : Math.round(margin * 1000) / 1000,
  };
}

/**
 * Prix d'achat maximum (avant taxes) pour respecter à la fois le ROI minimum
 * et le profit minimum. Retourne 0 si aucun prix d'achat ne fonctionne.
 */
export function maxBuyCost({ salePrice, amazonFees, settings = {}, minRoi = 0.3, minProfit = 3 }) {
  const {
    taxRegistered = false,
    taxRate = QC_TAX_RATE,
    purchaseTaxable = true,
    prepCost = 0,
    inboundCost = 0,
    storageCost = 0,
    otherCost = 0,
    feeTaxCharged = false,
  } = settings;
  const t = taxRegistered || !purchaseTaxable ? 0 : taxRate;
  const feeTax = feeTaxCharged && !taxRegistered ? amazonFees * taxRate : 0;
  // Ce qui reste après les frais qui ne dépendent pas du prix d'achat.
  const P = salePrice - amazonFees - feeTax - storageCost - otherCost;
  // ROI : (P - C - prep - inbound) / (C + prep + inbound) >= r  où C = buyCost * (1 + t)
  const byRoi = (P / (1 + minRoi) - prepCost - inboundCost) / (1 + t);
  // Profit : P - C - prep - inbound >= m
  const byProfit = (P - minProfit - prepCost - inboundCost) / (1 + t);
  const max = Math.min(byRoi, byProfit);
  return max > 0 ? Math.floor(max * 100) / 100 : 0;
}
