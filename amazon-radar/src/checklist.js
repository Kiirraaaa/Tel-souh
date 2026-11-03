// Plan de lancement (onglet « Plan »). Basé sur la recherche de novembre 2026.
// Les règles d'Amazon changent souvent : chaque étape dit où vérifier.
// Les identifiants (id) ne doivent pas changer : ils servent à mémoriser les cases cochées.

export const CHECKLIST = [
  {
    id: 'compte',
    title: '1. Compte Amazon prêt',
    when: 'Semaine 1',
    goal: 'Un compte Seller Central vérifié, réglé sur amazon.ca, avec le forfait Professionnel.',
    steps: [
      {
        id: 'compte-verif',
        title: 'Confirmer que la vérification d\'identité est terminée',
        detail: 'Seller Central → Paramètres → Informations sur le compte. Garde exactement le même nom et la même adresse partout (pièce d\'identité, banque, Seller Central, factures fournisseurs) : une différence fait refuser les factures plus tard.',
      },
      {
        id: 'compte-pro',
        title: 'Passer ou rester au forfait Professionnel (29,99 $/mois)',
        detail: 'Obligatoire pour demander l\'approbation de catégories et pour créer ton accès SP-API (l\'app). Rentable dès environ 21 ventes par mois. Vérifie tes factures passées : sans annonce active, tu ne devrais pas avoir été facturé.',
        link: { label: 'Tarifs amazon.ca', url: 'https://sell.amazon.ca/pricing' },
      },
      {
        id: 'compte-ca',
        title: 'Commencer sur amazon.ca seulement',
        detail: 'Vendre sur amazon.com depuis le Québec en 2026 demande un courtier en douane, un importateur officiel et des droits de douane qui changent souvent. On y reviendra plus tard.',
      },
      {
        id: 'compte-sante',
        title: 'Repérer la page Santé du compte',
        detail: 'Seller Central → Performance → Santé du compte. Objectifs : taux de défauts de commande sous 1 %, note de santé du compte de 200 ou plus. À regarder chaque semaine.',
      },
    ],
  },
  {
    id: 'taxes',
    title: '2. Entreprise et taxes (Québec)',
    when: 'Semaine 1',
    goal: 'Savoir si tu t\'inscris à la TPS/TVQ et sous quel nom tu vends.',
    steps: [
      {
        id: 'taxes-neq',
        title: 'Décider du nom : ton nom ou un nom d\'entreprise',
        detail: 'Sous ton propre nom et prénom : pas d\'immatriculation obligatoire. Sous un autre nom (ex. « XYZ Commerce ») : immatriculation au Registraire des entreprises (NEQ, 41 $, puis 41 $ par année avec la mise à jour annuelle obligatoire). Le NEQ aide aussi à ouvrir des comptes chez des distributeurs.',
        link: { label: 'Registraire des entreprises', url: 'https://www.quebec.ca/entreprises-et-travailleurs-autonomes/demarrer-entreprise/immatriculer-constituer-entreprise/immatriculer-constituer-entreprise-formes-juridiques/personne-physique-entreprise-individuelle' },
      },
      {
        id: 'taxes-tpstvq',
        title: 'Décider de l\'inscription TPS/TVQ (avec un comptable)',
        detail: 'Obligatoire au-delà de 30 000 $ de ventes. En dessous, c\'est volontaire, mais souvent rentable pour un revendeur : tu récupères les 14,975 % payés sur ton inventaire. Sans inscription, Amazon perçoit les taxes sur tes ventes à ta place. Inscription auprès de Revenu Québec pour les deux taxes.',
        link: { label: 'Revenu Québec : petit fournisseur', url: 'https://www.revenuquebec.ca/fr/entreprises/taxes/tpstvh-et-tvq/inscription-aux-fichiers-de-la-tps-et-de-la-tvq/petit-fournisseur/' },
      },
      {
        id: 'taxes-app',
        title: 'Régler l\'app selon ton choix',
        detail: 'Onglet Réglages → « Je suis inscrit à la TPS/TVQ ». Non inscrit : l\'app ajoute 14,975 % à chaque coût d\'achat, sinon ton ROI serait faux.',
      },
      {
        id: 'taxes-compta',
        title: 'Ouvrir un dossier de comptabilité simple',
        detail: 'Un compte bancaire séparé, un dossier pour chaque facture (par ASIN), et le journal d\'achats de l\'app. Garde tout 6 ans. Tes revenus vont sur le formulaire TP-80 (Québec) et T2125 (fédéral).',
      },
    ],
  },
  {
    id: 'outils',
    title: '3. Outils',
    when: 'Semaine 1-2',
    goal: 'SAS bien configuré, l\'app branchée, le matériel d\'étiquetage prêt.',
    steps: [
      {
        id: 'outils-sas-ca',
        title: 'SAS : marché amazon.ca et Seller Central connecté',
        detail: 'Dans SAS, modifie ton profil actif : marché amazon.ca. Connecte Seller Central (panneau Alertes). Sans ça, SAS n\'affiche pas si un produit est restreint pour toi. Seller Central doit aussi être sur le Canada.',
        link: { label: 'Aide SellerAmp', url: 'https://support.selleramp.com/portal/en/kb/articles/eligible-to-buy-issues' },
      },
      {
        id: 'outils-sas-criteres',
        title: 'SAS : ROI minimum 30 %, profit minimum 4 $',
        detail: 'Active aussi l\'affichage du profit et du prix d\'équilibre dans Quick Info (masqués par défaut). Entre tes coûts par unité : étiquette et sac (~0,25 $), envoi (~0,50 $). Non inscrit aux taxes : ajoute 14,975 % au prix d\'achat.',
      },
      {
        id: 'outils-etiquettes',
        title: 'Acheter le matériel d\'étiquetage',
        detail: 'Depuis 2026, chaque unité doit porter une étiquette Amazon (FNSKU) posée par toi : Amazon a arrêté son service de préparation au Canada le 1er juillet 2026. Il te faut une imprimante thermique d\'étiquettes, des étiquettes, des sacs transparents, du papier bulle, des boîtes et une balance (environ 100 à 300 $).',
      },
      {
        id: 'outils-spapi',
        title: 'Créer ton accès SP-API et le mettre dans l\'app',
        detail: 'Seller Central → Applications et services → Développer des applications (ou le Solution Provider Portal). Crée une application privée, autorise-la toi-même et copie les 3 codes dans le fichier .env de l\'app. Gratuit : Amazon a annulé ses frais pour développeurs en mai 2026. Le guide pas à pas est dans le README.',
      },
    ],
  },
  {
    id: 'test',
    title: '4. Premier achat test (arbitrage)',
    when: 'Semaine 2-3',
    goal: '10 à 15 produits, 3 à 5 unités chacun, environ 500 à 1 000 $, tous vérifiés dans SAS et dans l\'app.',
    steps: [
      {
        id: 'test-recherche',
        title: 'Scanner 100 à 300 produits, en garder 15 à 25',
        detail: 'Garde seulement les produits qui passent tout : autorisé pour toi, ROI et profit au-dessus du minimum, ventes régulières sur Keepa (90 jours), au plus 8 vendeurs FBA près du prix Buy Box, Amazon pas présent la plupart du temps.',
      },
      {
        id: 'test-alertes',
        title: 'Éliminer automatiquement les produits à risque',
        detail: 'Alerte PI jaune ou rouge, marque « Generic », marque privée, matière dangereuse (batteries, aérosols, parfum, vernis), produit qui fond, variations, emballage anglais seulement. Évite aussi l\'épicerie et les suppléments avec date d\'expiration au début.',
      },
      {
        id: 'test-app',
        title: 'Passer ta liste dans l\'app',
        detail: 'Onglet Analyser : colle les ASIN avec ton prix d\'achat, ou les colonnes de ta feuille Google Sheets exportée depuis SAS. L\'app confirme l\'admissibilité avec ton compte, les vrais frais, le prix d\'achat maximum et ta part des ventes par mois.',
      },
      {
        id: 'test-achat',
        title: 'Acheter 3 à 5 unités par produit, avec preuve détaillée',
        detail: 'Préfère les magasins dont le reçu ou la confirmation de commande nomme le produit (Walmart.ca, Canadian Tire, Best Buy, Indigo). Les reçus Winners/HomeSense sont trop vagues. Note chaque achat dans le journal de l\'app. Garde 50 % de ton budget pour janvier.',
      },
    ],
  },
  {
    id: 'envoi',
    title: '5. Premier envoi à Amazon',
    when: 'Semaine 3-4',
    goal: 'Une première expédition reçue dans un entrepôt Amazon.',
    steps: [
      {
        id: 'envoi-annonces',
        title: 'Créer tes offres sur les fiches existantes',
        detail: 'Catalogue → Ajouter un produit → cherche l\'ASIN → état « Neuf » → Expédié par Amazon. Ne crée jamais de nouvelle fiche pour une marque : depuis juin 2026, c\'est réservé aux marques et à leurs revendeurs autorisés.',
      },
      {
        id: 'envoi-prep',
        title: 'Préparer et étiqueter chaque unité',
        detail: 'Étiquette FNSKU (X00…) sur chaque unité, qui cache le code-barres d\'origine. Sac transparent scellé si nécessaire, avec avertissement de suffocation si l\'ouverture fait 12,7 cm ou plus.',
      },
      {
        id: 'envoi-s2a',
        title: 'Faire l\'envoi avec « Envoyer à Amazon »',
        detail: 'Étapes : choisir l\'inventaire → emballer → confirmer le transport (UPS partenaire, environ 15 $ par boîte de 20 kg ; regarde aussi les frais de placement, environ 0,27 $ par unité) → imprimer les étiquettes de boîte. Amazon choisit l\'entrepôt : depuis 2025, ce sera en Ontario. Boîtes de 22,5 kg et 63,5 cm par côté maximum.',
      },
      {
        id: 'envoi-suivi',
        title: 'Suivre la réception',
        detail: 'En novembre et décembre, la réception peut prendre une à deux semaines. Passe le statut à « envoyé » dans le journal d\'achats.',
      },
    ],
  },
  {
    id: 'ventes',
    title: '6. Premières ventes et bilan',
    when: 'Semaine 4-8',
    goal: 'Comparer le profit prévu au profit réel et garder seulement ce qui marche.',
    steps: [
      {
        id: 'ventes-frais',
        title: 'Comparer les frais réels aux frais prévus',
        detail: 'Rapport de paiement Seller Central. Note les écarts (frais de période des Fêtes du 15 octobre au 14 janvier, surcharge carburant de 3,5 %, frais de placement). Regarde aussi si des taxes apparaissent sur les frais Amazon : si oui et que tu n\'es pas inscrit, coche l\'option dans Réglages.',
      },
      {
        id: 'ventes-reassort',
        title: 'Racheter seulement ce qui s\'est vendu en moins de 30 jours',
        detail: 'Baisse le prix de ce qui ne bouge pas après 45 à 60 jours. Plus de 180 jours en entrepôt = frais d\'entreposage prolongé. En dernier recours, Amazon Liquidations (15 % + 0,25 à 1,90 $ par unité).',
      },
      {
        id: 'ventes-retours',
        title: 'Prévoir les retours de janvier',
        detail: 'Les achats faits du 1er novembre au 31 décembre peuvent être retournés jusqu\'au 31 janvier. Garde une marge de sécurité.',
      },
      {
        id: 'ventes-kpi',
        title: 'Faire ton bilan chaque semaine',
        detail: 'Argent investi et argent revenu, ROI réel comparé au ROI prévu, unités qui dorment, retours, santé du compte.',
      },
    ],
  },
  {
    id: 'wholesale',
    title: '7. Passer au wholesale',
    when: 'Mois 2-3 et plus',
    goal: 'Ouvrir 1 à 3 comptes chez des marques ou des distributeurs canadiens.',
    steps: [
      {
        id: 'wh-conditions',
        title: 'Vérifier que tu es prêt',
        detail: '2 à 3 mois d\'achats rentables qui se répètent, 5 000 à 10 000 $ disponibles, NEQ et numéros de TPS/TVQ, un courriel à ton nom de domaine (pas Gmail) et un site simple.',
      },
      {
        id: 'wh-liste',
        title: 'Faire la liste des marques à contacter',
        detail: 'Pars des produits qui se vendent bien pour toi, ou de fiches avec plusieurs vendeurs FBA et sans Amazon. Cherche « devenir détaillant » ou « wholesale » sur le site de la marque, ou demande qui est son distributeur au Canada. Privilégie l\'emballage bilingue. Pas Faire.com : ses conditions interdisent la revente sur Amazon.',
      },
      {
        id: 'wh-courriels',
        title: 'Contacter 20 marques par semaine',
        detail: 'Présente-toi comme détaillant en ligne québécois. Demande la liste de prix, la commande minimum et la permission écrite de vendre sur Amazon.ca. Attends-toi à beaucoup de refus : 2 à 3 oui sur 20 est déjà bien.',
      },
      {
        id: 'wh-analyse',
        title: 'Analyser chaque liste de prix avec l\'app avant de commander',
        detail: 'Importe la liste du fournisseur (codes-barres et prix) : l\'app trouve les ASIN, vérifie si tu peux les vendre et calcule le profit. Ensuite, vérifie les meilleurs produits un par un dans SAS (Keepa, alertes).',
      },
      {
        id: 'wh-factures',
        title: 'Garder chaque facture pour les approbations',
        detail: 'Une facture de fabricant ou de distributeur, payée, datée de moins de 180 jours, à ton nom et ton adresse exacts de Seller Central, souvent pour 10 unités ou plus. C\'est ce qui permet de débloquer une catégorie ou une marque.',
      },
    ],
  },
];
