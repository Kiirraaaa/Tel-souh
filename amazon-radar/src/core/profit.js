// Calcul du profit par unité pour un produit vendu sur Amazon (FBA ou FBM).
//
// Tous les montants sont dans la devise du marketplace (CAD pour amazon.ca).
// Le prix de vente est AVANT taxes : les taxes de vente payées par le client
// (TPS/TVQ/TVH) ne font pas partie du revenu du vendeur.
//
// Taxes québécoises (TPS 5 % + TVQ 9,975 % = 14,975 %). Un vendeur inscrit
// récupère toutes les taxes qu'il paie (CTI/RTI) : pour lui, aucune n'est un coût.
// Pour un vendeur NON inscrit :
// - Achats d'inventaire : taxés, et la taxe est perdue → ajoutée au coût.
// - Préparation, envoi vers Amazon, entreposage : services et fournitures taxés
//   (Amazon facture la TPS/TVQ sur les frais qui ne sont pas liés à une commande)
//   → taxe ajoutée.
// - Frais par commande (commission, frais FBA) : Amazon perçoit les taxes sur la
//   vente à sa place et ces frais sont normalement détaxés → pas ajoutée. Si sa
//   facture Amazon montre quand même des taxes sur ces frais, `feeTaxCharged` les ajoute.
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
function costParts({ amazonFees, settings }) {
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
  const lost = taxRegistered ? 0 : taxRate; // taxe non récupérable
  return {
    purchaseRate: purchaseTaxable ? lost : 0,
    prepCost,
    inboundCost,
    storageCost,
    otherCost,
    serviceTax: (prepCost + inboundCost + storageCost) * lost,
    serviceTaxBeforeSale: (prepCost + inboundCost) * lost, // payée avant la vente : fait partie de l'argent investi
    feeTax: feeTaxCharged ? amazonFees * lost : 0,
  };
}

export function computeProfit({ salePrice, amazonFees, buyCost, settings = {} }) {
  for (const [name, v] of Object.entries({ salePrice, amazonFees, buyCost })) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new TypeError(`${name} doit être un nombre positif (reçu : ${v})`);
    }
  }
  const c = costParts({ amazonFees, settings });
  const purchaseTax = buyCost * c.purchaseRate;
  // Argent sorti pour avoir l'unité chez Amazon (base du ROI).
  const landedCost = buyCost + purchaseTax + c.prepCost + c.inboundCost + c.serviceTaxBeforeSale;
  const storageTax = c.serviceTax - c.serviceTaxBeforeSale;
  const totalCosts = landedCost + amazonFees + c.feeTax + c.storageCost + storageTax + c.otherCost;
  const profit = salePrice - totalCosts;
  const roi = landedCost > 0 ? profit / landedCost : null;
  const margin = salePrice > 0 ? profit / salePrice : null;

  return {
    salePrice: round2(salePrice),
    amazonFees: round2(amazonFees),
    buyCost: round2(buyCost),
    purchaseTax: round2(purchaseTax),
    serviceTax: round2(c.serviceTax),
    feeTax: round2(c.feeTax),
    prepCost: round2(c.prepCost),
    inboundCost: round2(c.inboundCost),
    storageCost: round2(c.storageCost),
    otherCost: round2(c.otherCost),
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
  const c = costParts({ amazonFees, settings });
  const t = c.purchaseRate;
  // Ce qui reste après les frais qui ne dépendent ni du prix d'achat ni de l'investissement.
  const P = salePrice - amazonFees - c.feeTax - c.storageCost - (c.serviceTax - c.serviceTaxBeforeSale) - c.otherCost;
  const fixedInvest = c.prepCost + c.inboundCost + c.serviceTaxBeforeSale;
  // ROI : (P - C - fixe) / (C + fixe) >= r  où C = prix d'achat × (1 + t)
  const byRoi = (P / (1 + minRoi) - fixedInvest) / (1 + t);
  // Profit : P - C - fixe >= m
  const byProfit = (P - minProfit - fixedInvest) / (1 + t);
  const max = Math.min(byRoi, byProfit);
  return max > 0 ? Math.floor(max * 100) / 100 : 0;
}
