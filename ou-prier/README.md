# Où Prier

Une application mobile (iOS, Android et web) qui recense les endroits d'une ville où l'on peut
faire sa prière **en dehors d'une mosquée** — commerces, restaurants, salles de recueillement,
centres communautaires — en plus des mosquées et salles de prière déjà cartographiées.

Elle répond à une question précise : *« Il me reste 25 minutes avant la fin de Dhuhr. Où
puis-je prier, à pied, d'ici là ? »*

| Carte et lieux proches | Fiche d'un lieu | Ajouter un lieu | Horaires et qibla | Thème sombre |
| --- | --- | --- | --- | --- |
| ![Carte](docs/captures/carte.png) | ![Lieu](docs/captures/lieu.png) | ![Ajout](docs/captures/ajout.png) | ![Prières](docs/captures/prieres.png) | ![Sombre](docs/captures/carte-sombre.png) |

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
- **Vie privée** : pas de compte, pas de publicité, pas de mesure d'audience. Les coordonnées
  de l'utilisateur ne quittent jamais le téléphone ; les serveurs ne reçoivent que des zones
  de carte (le fournisseur du fond de carte — Plans d'Apple sur iPhone, sauf si la personne
  choisit OpenStreetMap dans les réglages ; OpenStreetMap sur Android et sur le web — voit donc
  le quartier affiché ; c'est dit dans l'application).
- Français et anglais, thème clair et sombre, utilisable hors ligne pour les zones déjà vues.

## L'essayer

Il faut un ordinateur (Mac, Windows ou Linux) avec [Node.js](https://nodejs.org) **22.13 ou
plus récent** (la version « LTS » proposée sur le site convient), et un compte Expo gratuit
([expo.dev/signup](https://expo.dev/signup)).

```bash
cd ou-prier
npm install
npx expo login     # une fois : ouvre le navigateur pour se connecter au compte Expo
npx expo start
```

- **Dans un navigateur** : appuyez sur `w` dans le terminal.
- **Sur un téléphone** : installez l'application **Expo Go**, connectez-vous-y avec le
  **même compte Expo** (avatar en haut à droite), puis scannez le code QR affiché dans le
  terminal (avec l'appareil photo sur iPhone). Le téléphone et l'ordinateur doivent être sur
  le même réseau Wi-Fi ; sinon, lancez `npx expo start --tunnel`.

Deux obstacles fréquents, d'après la documentation d'Expo au moment d'écrire ces lignes
(novembre 2026) :

- *« Sign in required »* : depuis la version 57 d'Expo Go, il faut être connecté au même
  compte dans le terminal **et** dans Expo Go.
- *Projet « incompatible » avec Expo Go* : ce projet utilise la version 58 d'Expo, et
  l'Expo Go de l'App Store peut être plus ancien. Sur iPhone, Expo indique alors d'ouvrir
  [sign.expo.dev](https://sign.expo.dev), d'y choisir la version 58 et de suivre les étapes
  (identifiant Apple, iPhone relié à l'ordinateur) pour installer l'Expo Go correspondant.
  L'installation est à refaire quand son certificat expire.

Sans autre réglage, l'application est en **mode personnel** : les lieux que vous ajoutez
restent sur votre téléphone. Pour que les lieux soient **partagés entre tous les
utilisateurs**, suivez [`supabase/README.md`](supabase/README.md) (environ 15 minutes,
gratuit).

## Ce qui a été vérifié — et ce qui ne l'a pas été

Vérifié automatiquement :

| Quoi | Commande | Résultat |
| --- | --- | --- |
| Logique (horaires, distances, cache, formulaires, traductions…) | `npm test` | 238 tests |
| Types et analyse statique | `npm run typecheck`, `npm run lint` | aucun défaut |
| Page de carte dans un vrai navigateur, côté web et côté mobile, souris et doigts | `npm run e2e:map` | 53 contrôles |
| Parcours complet de l'application web (mode personnel) | `npm run build:web && npm run e2e` | 26 contrôles |
| Mode partagé : plusieurs personnes, chacune dans son navigateur, sur une même base | `npm run e2e:community` | 32 contrôles |
| Sécurité de la base partagée sur un vrai PostgreSQL, y compris sous des rafales de demandes simultanées | `npm run test:db` | 143 contrôles |
| Compilation des versions iOS et Android | `npx expo export --platform ios --platform android` | réussie |

Le code a aussi été relu par trois relecteurs indépendants (comportement sur téléphone,
logique, sécurité et vie privée). Leurs 24 constats ont été vérifiés un par un, corrigés et
couverts par des tests chaque fois que c'était possible sans appareil. Une recommandation
reste à mettre en œuvre : l'affichage d'un CAPTCHA à la création du compte anonyme, pour
freiner la création de comptes en série (voir `supabase/README.md`).

**Non vérifié : le fonctionnement sur un vrai iPhone ou un vrai téléphone Android.**
L'application a été développée et testée dans un navigateur ; les versions iOS et Android
compilent, mais personne ne les a encore utilisées sur un appareil. La relecture « comme sur
un téléphone » a trouvé et fait corriger huit défauts invisibles dans un navigateur — il en
reste sûrement. Avant de diffuser, testez en priorité sur téléphone :

1. la carte : déplacement, zoom à deux doigts, appui long pour ajouter un lieu ;
2. le retour dans l'application après un passage par l'application d'itinéraire (la carte
   doit réapparaître là où elle était) ;
3. l'ajout d'un lieu : choix de la position, puis formulaire avec le clavier ouvert ;
4. la demande de position, puis la boussole de la qibla ;
5. le bas des écrans sur un iPhone sans bouton d'accueil (rien ne doit passer sous la barre).

**Non vérifié non plus : un vrai projet Supabase.** Le mode partagé est testé de bout en
bout sur un vrai PostgreSQL avec le schéma de l'application — toutes les règles (qui peut
faire quoi, limites quotidiennes, doublons, masquage après signalements) s'exécutent pour de
bon — mais la couche HTTP que Supabase place devant la base est imitée par un programme de
test (`e2e/supabase-emulator.mjs`). Le premier essai sur votre projet reste à faire : suivez
[`supabase/README.md`](supabase/README.md), puis ajoutez un lieu depuis deux téléphones.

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
   hébergeur et à votre pays, et nommez-y le fournisseur de fond de carte choisi : c'est lui
   qui voit, avec l'adresse IP, quelle zone de la carte chaque personne affiche. Déclarez-le
   aussi dans les formulaires « confidentialité » des stores (position approximative
   partagée avec un tiers pour le fonctionnement de l'application).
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
- **Demande de retrait par un responsable** : obéie immédiatement et sans preuve, parce
  qu'un commerce qui ne veut pas figurer sur la carte doit pouvoir en sortir tout de suite.
  En contrepartie, quelqu'un de mal intentionné peut faire retirer deux lieux par compte :
  c'est vous qui rétablissez, dans Supabase (voir `supabase/README.md`).
- **Une mosquée d'OpenStreetMap n'est jamais remplacée** par le lieu d'un autre
  utilisateur placé au même endroit (n'importe qui pourrait sinon la faire disparaître) :
  les deux sont affichés. Seul votre propre lieu remplace, pour vous, sa fiche OpenStreetMap.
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
npm run e2e:community  # mode partagé à plusieurs, sur un vrai PostgreSQL (construit dist-community/)
npm run test:db      # contrôles de sécurité de la base (PostgreSQL requis)
npm run build:map    # régénérer les fichiers Leaflet intégrés (après une mise à jour de Leaflet)
npm run format       # remettre le code en forme
```

Les commandes `e2e` demandent Playwright (`npm i -D playwright`, puis
`npx playwright install chromium`). `e2e:community` et `test:db` demandent en plus
PostgreSQL 15 ou plus récent installé sur la machine (`initdb`, `pg_ctl`, `psql`,
`pgbench`) ; ils créent une base temporaire et la suppriment à la fin.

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
