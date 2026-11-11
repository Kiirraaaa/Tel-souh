# Où Prier

Une application mobile (iOS, Android et web) qui recense les endroits d'une ville où l'on peut
faire sa prière **en dehors d'une mosquée** — commerces, restaurants, salles de recueillement,
centres communautaires — en plus des mosquées et salles de prière déjà cartographiées.

Elle répond à une question précise : *« Il me reste 25 minutes avant la fin de Dhuhr. Où
puis-je prier, à pied, d'ici là ? »*

| Carte et lieux proches | Fiche d'un lieu | Horaires et qibla | Thème sombre |
| --- | --- | --- | --- |
| ![Carte](docs/captures/carte.png) | ![Lieu](docs/captures/lieu.png) | ![Prières](docs/captures/prieres.png) | ![Sombre](docs/captures/carte-sombre.png) |

## Ce que fait l'application

- **Carte et liste des lieux proches**, triés par distance, avec le temps de marche et une
  indication « atteignable à temps » calculée d'après la prière en cours.
- **Mosquées et salles de prière** issues d'OpenStreetMap : la carte n'est jamais vide.
- **Lieux ajoutés par la communauté** : type de lieu, consignes d'accès, ce qu'on trouve sur
  place (espace femmes, ablutions, tapis, accès en fauteuil…), accord du responsable.
- **Confiance** : « J'ai prié ici », signalement, masquage automatique des lieux signalés,
  mention « à revérifier » quand personne n'a confirmé un lieu depuis six mois.
- **Horaires de prière** calculés sur le téléphone (15 méthodes, école hanafite ou standard,
  règles des hautes latitudes) et **direction de la qibla** avec boussole.
- **Vie privée** : pas de compte, pas de publicité, pas de mesure d'audience. La position
  reste sur le téléphone ; les serveurs ne reçoivent qu'un rectangle de carte.
- Français et anglais, thème clair et sombre, utilisable hors ligne pour les zones déjà vues.

## L'essayer

Il faut [Node.js](https://nodejs.org) 20 ou plus récent.

```bash
cd ou-prier
npm install
npx expo start
```

- **Sur votre téléphone** : installez l'application **Expo Go** (App Store / Google Play) et
  scannez le code QR affiché dans le terminal. Le téléphone et l'ordinateur doivent être sur
  le même réseau Wi-Fi.
- **Dans un navigateur** : appuyez sur `w` dans le terminal.

Sans autre réglage, l'application est en **mode personnel** : les lieux que vous ajoutez
restent sur votre téléphone. Pour que les lieux soient **partagés entre tous les
utilisateurs**, suivez [`supabase/README.md`](supabase/README.md) (environ 15 minutes,
gratuit).

## Ce qui a été vérifié — et ce qui ne l'a pas été

Vérifié automatiquement :

| Quoi | Commande | Résultat |
| --- | --- | --- |
| Logique (horaires, distances, cache, formulaires, traductions…) | `npm test` | 161 tests |
| Types et analyse statique | `npm run typecheck`, `npm run lint` | aucun défaut |
| Page de carte dans un vrai navigateur, côté web et côté mobile | `npm run e2e:map` | 40 contrôles |
| Parcours complet de l'application web | `npm run build:web && npm run e2e` | 21 contrôles |
| Sécurité de la base partagée sur un vrai PostgreSQL | `npm run test:db` | 93 contrôles |
| Compilation des versions iOS et Android | `npx expo export --platform ios --platform android` | réussie |

**Non vérifié : le fonctionnement sur un vrai iPhone ou un vrai téléphone Android.**
L'application a été développée et testée dans un navigateur ; les versions iOS et Android
compilent, mais personne ne les a encore utilisées sur un appareil. Avant de la diffuser,
testez en priorité sur téléphone : l'affichage de la carte, la demande de position, la
boussole, l'ouverture de l'itinéraire, et le formulaire d'ajout avec le clavier ouvert.

De même, la connexion à un vrai projet Supabase n'a pas pu être essayée ici : les règles de
la base sont testées sur PostgreSQL et le client sur des réponses simulées.

## Réglages (fichier `.env`)

Copiez `.env.example` en `.env`. Tout est facultatif pour essayer ; voici ce que chaque
réglage apporte.

| Variable | Rôle |
| --- | --- |
| `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_KEY` | Active le partage des lieux entre utilisateurs. |
| `EXPO_PUBLIC_APP_ORIGIN` | Adresse https de votre site. Les serveurs de cartes exigent que l'application s'identifie. **Obligatoire avant publication.** |
| `EXPO_PUBLIC_CONTACT_EMAIL` | Contact affiché dans l'application (demandes de retrait, données personnelles). |
| `EXPO_PUBLIC_TILE_URL` et associées | Fournisseur du fond de carte (voir ci-dessous). |

Ces valeurs sont intégrées à l'application et donc publiques : n'y mettez aucun secret.

## Avant de publier

L'application est fonctionnelle, mais une publication sur les stores demande encore ceci :

1. **Tester sur de vrais téléphones** (voir plus haut) et corriger ce qui en ressort.
2. **Un fond de carte autorisé.** Le serveur d'OpenStreetMap utilisé par défaut est un
   service bénévole réservé au développement et aux usages légers ; il peut bloquer une
   application publiée. Choisissez un fournisseur de tuiles « raster » (plusieurs ont une
   offre gratuite avec clé : vérifiez leurs conditions pour un usage commercial) et
   renseignez `EXPO_PUBLIC_TILE_URL` et `EXPO_PUBLIC_TILE_ATTRIBUTION`.
3. **Un site et une adresse de contact** : `EXPO_PUBLIC_APP_ORIGIN` et
   `EXPO_PUBLIC_CONTACT_EMAIL`. La version web peut servir de site
   (`npm run build:web`, puis hébergement du dossier `dist/`, par exemple avec EAS Hosting).
4. **La base partagée** ([`supabase/README.md`](supabase/README.md)) et l'habitude de
   consulter les signalements.
5. **Une politique de confidentialité publiée** (les stores l'exigent). La page
   « Confidentialité et sources » de l'application en donne la base ; adaptez-la à votre
   hébergeur et à votre pays.
6. **Un avis juridique** sur deux points :
   - la loi locale sur la pratique religieuse dans les lieux publics. Au Québec, la *Loi sur
     le renforcement de la laïcité* (2026) encadre la prière dans les établissements publics
     et la pratique collective dans l'espace public ; l'application le rappelle aux
     contributeurs, mais c'est à vous de décider quels types de lieux accepter ;
   - la licence des données (voir « Décisions prises pour vous »).
7. **Les comptes développeur** Apple (99 $ US/an) et Google (25 $ US, une fois), puis la
   compilation et l'envoi avec [EAS](https://docs.expo.dev/eas/) :
   `npx eas-cli@latest build` puis `npx eas-cli@latest submit`. EAS vous demandera les
   identifiants d'application (`ios.bundleIdentifier`, `android.package`) à la première
   compilation.
8. **Amorcer la carte.** Une carte de lieux vide ne sert à personne : avant d'en parler,
   ajoutez vous-même, avec l'accord des responsables, quelques dizaines de lieux dans un
   quartier précis.

## Décisions prises pour vous (à confirmer)

- **Nom** : « Où Prier » est un nom de travail. Aucune application de ce nom n'a été trouvée
  par recherche web, mais ni les stores ni les registres de marques n'ont été consultés.
  « Musalla » et « Sajda » sont déjà pris.
- **Licence des contributions** : la charte de l'application indique que les lieux ajoutés
  sont publiés sous licence libre **ODbL**, comme OpenStreetMap. Raison : la carte affiche
  côte à côte des mosquées d'OpenStreetMap et des lieux de la communauté, et la licence
  d'OpenStreetMap peut imposer ce partage quand les deux sont mêlés. Si vous préférez garder
  vos données fermées, il faudrait interdire l'ajout de mosquées et de salles de prière par
  la communauté et modifier la règle 7 de la charte (`src/i18n/locales/*/legal.ts`).
- **Pas d'abonnement** dans cette application : les applications comparables sont gratuites
  ou financées par le don, et faire payer l'accès à un lieu de prière serait mal reçu.
- **Signalements** : pas de file d'attente de validation (vous ne pourriez pas la tenir
  seul) ; publication immédiate avec la mention « Nouveau · non vérifié », masquage
  automatique après trois signalements.
- **Ville par défaut** quand la position est inconnue : la grande ville francophone du pays
  du téléphone, Montréal sinon (`src/features/location/default-center.ts`).

## Limites connues

- Pas de rappel par notification avant la fin d'une prière.
- Pas encore d'arabe (ni d'affichage de droite à gauche).
- Les mosquées viennent des serveurs publics « Overpass » d'OpenStreetMap, gérés par des
  bénévoles : l'application les sollicite très peu (mise en cache d'une semaine), mais si le
  nombre d'utilisateurs devient important il faudra héberger votre propre copie des données.
- Les horaires sont affichés dans le fuseau horaire du téléphone, même pour une ville
  choisie à la main dans un autre fuseau.
- OpenStreetMap ne renseigne ni les ablutions ni l'espace femmes des mosquées : ces
  informations n'existent que pour les lieux ajoutés par la communauté.

## Commandes

```bash
npm start            # lancer l'application (Expo)
npm run check        # types + analyse statique + tests
npm run build:web    # version web dans dist/
npm run e2e          # parcours complet dans un navigateur (après build:web)
npm run e2e:map      # contrôles de la page de carte
npm run test:db      # contrôles de sécurité de la base (PostgreSQL requis)
npm run build:map    # régénérer les fichiers Leaflet intégrés (après une mise à jour de Leaflet)
npm run format       # remettre le code en forme
```

`npm run e2e` et `npm run e2e:map` demandent Playwright (`npm i -D playwright`, puis
`npx playwright install chromium`).

## Organisation du code

```
src/app/                 écrans (un fichier = un écran)
src/components/          composants d'interface
src/features/map/        carte Leaflet (WebView sur mobile, iframe sur le web)
src/features/places/     lieux : modèle, OpenStreetMap, stockage local, base partagée
src/features/prayer/     horaires de prière et qibla
src/features/location/   position, boussole, recherche de ville
src/features/settings/   réglages
src/i18n/                textes français et anglais
supabase/                base de données partagée : schéma, tests, guide
e2e/                     vérifications dans un navigateur
```

## Crédits

Données cartographiques © les contributeurs d'[OpenStreetMap](https://www.openstreetmap.org/copyright)
(licence ODbL). Carte : [Leaflet](https://leafletjs.com). Horaires :
[adhan](https://github.com/batoulapps/adhan-js). Recherche de villes : Photon, par komoot.
