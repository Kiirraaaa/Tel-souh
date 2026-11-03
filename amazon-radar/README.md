# Amazon Radar

Outil privé pour décider quoi acheter et revendre sur amazon.ca, en complément de SellerAmp SAS.

- **Analyser** : colle des ASIN avec ton prix d'achat, ou importe une liste (feuille SAS exportée vers Google Sheets, liste de prix d'un fournisseur avec codes-barres). Pour chaque produit, l'app vérifie avec **ton** compte Seller Central :
  - si tu as le droit de le vendre ou s'il faut une approbation (avec le lien pour la demander) ;
  - le prix Buy Box, le nombre de vendeurs FBA et si Amazon vend lui-même ;
  - les vrais frais Amazon à ce prix ;
  - ton profit, ton ROI et ton **prix d'achat maximum**, avec la TPS/TVQ si tu n'es pas inscrit ;
  - un verdict : **ACHETER**, **À VÉRIFIER** ou **PASSER**, avec les raisons.
- **Achats** : journal de chaque achat (fournisseur, quantité, coût, preuve : facture ou reçu, statut jusqu'à la vente).
- **Stock FBA** : ton inventaire chez Amazon, relié à tes achats.
- **Plan** : les étapes de lancement à cocher.
- **Réglages** : ROI et profit minimums, coûts par unité, inscription TPS/TVQ.

L'app tourne sur ton ordinateur (http://127.0.0.1:8790). Tes données restent dans le dossier `data/`. Elle n'a besoin d'aucune bibliothèque externe.

Ce que l'app ne remplace pas : l'historique Keepa et les alertes de SAS (propriété intellectuelle, matières dangereuses). Fais toujours la vérification finale d'un produit dans SAS.

## Démarrer

Il te faut [Node.js](https://nodejs.org) version 20 ou plus récente.

```bash
cd amazon-radar
npm start
```

Ouvre http://127.0.0.1:8790. Sans accès SP-API, l'app tourne en **mode démo** avec des données inventées, clairement marquées.

Pour vérifier que tout fonctionne : `npm test`.

## Brancher ton compte Seller Central (SP-API)

Il faut le **forfait Professionnel**. L'inscription doit être faite par l'utilisateur principal du compte. C'est **gratuit** : Amazon avait annoncé des frais pour les développeurs en 2026, puis les a annulés le 12 mai 2026, et une application privée pour ton propre compte n'a jamais été visée.

1. **Profil développeur** : Seller Central → Applications et services → Développer des applications. En 2026, ce menu peut t'envoyer vers le **Solution Provider Portal** (Settings → Developer Profile). Dans « Data Access », choisis **Private Solution Provider** (pour ton propre compte seulement). Écris le profil avec tes propres mots (500 mots maximum) et réponds au questionnaire de sécurité ; Amazon peut vérifier ton identité. Rôles à demander : *Tarification* (Pricing), *Inscription de produits* (Product Listing), *Suivi des stocks et des commandes* (Inventory and Order Tracking), *Expédié par Amazon* (Amazon Fulfillment), et *Finances et comptabilité* (Finance and Accounting) pour les futurs bilans de profit. Aucun rôle donnant accès aux données personnelles des clients n'est nécessaire. Amazon peut prendre quelques jours pour approuver.
2. **Créer l'application** : « Ajouter une nouvelle application cliente », type API SP-API, avec les mêmes rôles. Note le **client ID** et le **client secret** (bouton « Afficher » à côté des identifiants LWA).
3. **Autoriser l'application sur ton compte** : dans la liste des applications, « Autoriser l'application » → génère un **refresh token** (il commence par `Atzr|`). Une application privée peut être autorisée même en état « Brouillon » : pas besoin de la publier. Attention : tu as droit à **10 autorisations** au maximum ; chaque clic en consomme une. Note-toi de vérifier dans un an si le jeton doit être renouvelé.
4. **Ton identifiant vendeur** : Seller Central → Paramètres → Informations sur le compte → « Votre jeton marchand » (Merchant Token).
5. Copie `.env.example` sous le nom `.env` et remplis :

```
MARKETPLACE=CA
LWA_CLIENT_ID=amzn1.application-oa2-client....
LWA_CLIENT_SECRET=...
LWA_REFRESH_TOKEN=Atzr|...
SELLER_ID=A1B2C3...
```

6. Relance `npm start`, puis Réglages → « Tester la connexion ».

Ne partage jamais le fichier `.env` : il donne accès à ton compte. Il est exclu de Git. Les règles d'Amazon (2026) demandent aussi de ne pas le mettre dans des journaux ou des adresses web, et l'app ne stocke aucune donnée de client.

## Utiliser SellerAmp SAS avec l'app

SAS n'a pas d'API publique ni d'export CSV direct. Il peut cependant **exporter les produits analysés vers une feuille Google Sheets** (SAS → Sheets → Setup, puis choisis les colonnes dans « Field Mappings » : ASIN, Cost Price, Sale Price, Quantity, Estimated Sales, Source URL, All Notes). Pour passer cette feuille dans l'app, tu as deux options :

- copier les colonnes dans Google Sheets (avec la ligne d'en-tête) et les coller dans « Liste collée » ;
- ou Fichier → Télécharger → CSV, puis importer le fichier.

Les colonnes reconnues sont ASIN, UPC/EAN, Cost Price/Prix d'achat, Sale Price/Prix de vente, Quantity, Estimated Sales, Title, Source URL, All Notes. Avec « Estimated Sales », l'app calcule ta part des ventes par mois et t'avertit si tu prévois d'en acheter trop. Pour une liste de prix de fournisseur, la colonne de code-barres suffit : l'app trouve l'ASIN correspondant, et analyse toutes les fiches si un code-barres en a plusieurs (unité, paquet).

## Ce que l'app appelle chez Amazon

| Besoin | Opération SP-API |
|---|---|
| Ai-je le droit de vendre ? | Listings Restrictions `getListingsRestrictions` (2021-08-01) |
| Titre, marque, rang des ventes | Catalog Items `getCatalogItem` (2022-04-01) |
| Code-barres → ASIN | Catalog Items `searchCatalogItems` (2022-04-01) |
| Buy Box, vendeurs, Amazon présent | Product Pricing `getItemOffersBatch` par lots de 20, sinon `getItemOffers` (v0) |
| Frais Amazon | Product Fees `getMyFeesEstimates` par lots de 20, sinon `getMyFeesEstimateForASIN` (v0) |
| Stock FBA | FBA Inventory `getInventorySummaries` (v1) |
| Test de connexion | Sellers `getMarketplaceParticipations` (v1) |

Amazon limite le nombre d'appels. Grâce aux lots de 20, une liste longue prend environ une demi-seconde par produit ; un seul produit prend quelques secondes. L'app attend et réessaie toute seule.

## Limites connues

- L'historique de prix et de rang (Keepa) n'est pas dans l'API d'Amazon. Pour l'ajouter un jour, il faudrait l'API Keepa (à partir d'environ 49 € par mois).
- Les frais renvoyés par Amazon peuvent ne pas inclure toutes les surcharges, comme les frais de période des Fêtes (15 octobre au 14 janvier) ou la surcharge carburant de 3,5 %. L'entreposage, les frais de placement et le transport ne sont jamais dans cette estimation : ils viennent de tes réglages. Compare avec ton premier rapport de paiement.
- Taxes : si tu n'es pas inscrit, l'app ajoute 14,975 % à tes achats, à ta préparation, à ton envoi et à l'entreposage, mais pas à la commission ni aux frais FBA (normalement détaxés pour toi). Si ton rapport de paiement montre des lignes « Tax on fee » sur ces frais, coche l'option dans Réglages.
- Le rang des ventes ne donne pas les ventes par mois : regarde l'estimation de SAS.
- Rien ne remplace la vérification des alertes PI et matières dangereuses dans SAS.
