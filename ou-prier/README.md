# Où Prier

Une application mobile (iOS, Android et web) qui recense les endroits d'une ville où l'on peut
faire sa prière **en dehors d'une mosquée** — commerces, restaurants, salles de recueillement,
centres communautaires — en plus des mosquées et salles de prière déjà cartographiées.

Elle répond à une question précise : *« Il me reste 25 minutes avant la fin de Dhuhr. Où
puis-je prier, à pied, d'ici là ? »*

| Carte et lieux proches | Fiche d'un lieu | Ajouter un lieu | Horaires de prière |
| --- | --- | --- | --- |
| ![Carte](docs/captures/carte.png) | ![Lieu](docs/captures/lieu.png) | ![Ajout](docs/captures/ajout.png) | ![Prières](docs/captures/prieres.png) |

| Boussole de la qibla | Réglages | Recherche d'une ville | Thème sombre |
| --- | --- | --- | --- |
| ![Qibla](docs/captures/qibla.png) | ![Réglages](docs/captures/reglages.png) | ![Recherche](docs/captures/recherche.png) | ![Sombre](docs/captures/carte-sombre.png) |

*Captures prises dans un navigateur, à la taille d'un iPhone. Sur un iPhone, le fond de carte
est celui de Plans d'Apple et la barre d'onglets est celle du système.*

**L'application en mouvement** (40 secondes, lieux d'exemple et fond de carte dessiné ; la même
visite existe en vidéo plus nette : [`docs/captures/visite.mp4`](docs/captures/visite.mp4)) :

![Visite de l'application](docs/captures/visite.gif)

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
- **Une interface pensée comme une application d'Apple** : barre d'onglets et en-têtes du
  système avec grands titres, carte Plans d'Apple sur iPhone, feuille qu'on tire vers le haut
  comme dans Plans, animations à ressort, retours haptiques (désactivables), effet de verre ou
  de flou sur ce qui flotte au-dessus de la carte, icônes SF Symbols sur iPhone. Les réglages
  d'accessibilité « Réduire les animations » et « Réduire la transparence » sont respectés.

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
- *Projet « incompatible » avec Expo Go* : ce projet utilise la version 58 d'Expo.
  Commencez par mettre Expo Go à jour dans l'App Store : sa fiche annonce la prise en charge
  de la version 58 depuis fin octobre 2026 (lu le 26 novembre 2026, sans pouvoir l'essayer).
  Si le message persiste, Expo indique d'ouvrir [sign.expo.dev](https://sign.expo.dev), d'y
  choisir la version 58 et de suivre les étapes (identifiant Apple, iPhone relié à
  l'ordinateur) pour installer l'Expo Go correspondant ; cette installation est à refaire
  quand son certificat expire.

Sans autre réglage, l'application est en **mode personnel** : les lieux que vous ajoutez
restent sur votre téléphone. Pour que les lieux soient **partagés entre tous les
utilisateurs**, suivez [`supabase/README.md`](supabase/README.md) (environ 15 minutes,
gratuit).

## Ce qui a été vérifié — et ce qui ne l'a pas été

Vérifié automatiquement :

| Quoi | Commande | Résultat |
| --- | --- | --- |
| Logique (horaires, distances, cache, formulaires, traductions…) | `npm test` | 468 tests |
| Types et analyse statique | `npm run typecheck`, `npm run lint` | aucun défaut |
| Page de carte dans un vrai navigateur, côté web et côté mobile, souris et doigts | `npm run e2e:map` | 59 contrôles |
| Parcours complet de l'application web (mode personnel) | `npm run build:web && npm run e2e` | 48 contrôles |
| Mode partagé : plusieurs personnes, chacune dans son navigateur, sur une même base | `npm run e2e:community` | 33 contrôles |
| Sécurité de la base partagée sur un vrai PostgreSQL, y compris sous des rafales de demandes simultanées | `npm run test:db` | 143 contrôles |
| Compilation des versions iOS et Android | `npx expo export --platform ios --platform android` | réussie |

Le code a aussi été relu par trois relecteurs indépendants (comportement sur téléphone,
logique, sécurité et vie privée). Leurs 24 constats ont été vérifiés un par un, corrigés et
couverts par des tests chaque fois que c'était possible sans appareil. Une recommandation
reste à mettre en œuvre : l'affichage d'un CAPTCHA à la création du compte anonyme, pour
freiner la création de comptes en série (voir `supabase/README.md`).

La refonte de l'interface (novembre 2026) a été relue à son tour, deux fois : une relecture
« comme sur un vrai iPhone », qui cherchait ce qui marche dans un navigateur mais casserait
sur un téléphone, et une relecture de code générale. Leurs constats ont été corrigés.

**Vu une seule fois sur un vrai iPhone** (27 novembre 2026, Expo Go, iOS 26, mode sombre) :
une capture de l'écran Carte. Elle a montré que la nouvelle interface démarre (carte
d'Apple, barre d'onglets du système, feuille, verre) et trois défauts, corrigés depuis : le
logo « Plans » flottait au milieu de la carte au lieu d'être posé au-dessus de la feuille,
les commerces d'Apple encombraient la carte, et les lieux étaient les ballons d'Apple au
lieu des épingles de l'application. La même cause faisait enregistrer un nouveau lieu une
quarantaine de mètres au sud de l'épingle. **Ces corrections n'ont pas encore été revues
sur l'appareil.**

**Non vérifié : tout le reste sur un vrai iPhone, et tout sur un vrai téléphone Android.**
L'application a été développée et testée dans un navigateur ; les versions iOS et Android
compilent. Les relectures « comme sur un téléphone » ont trouvé et fait corriger onze
défauts invisibles dans un navigateur, la première capture trois de plus — il en reste
sûrement : la barre d'onglets, les en-têtes, la carte de l'iPhone, les gestes, le verre et
les vibrations sont des éléments du système qu'un navigateur ne montre pas. Avant de
diffuser, testez en priorité sur iPhone :

1. **la carte**, qui est sur iPhone celle de Plans d'Apple : déplacement, zoom à deux
   doigts, choix d'un lieu, appui long pour ajouter un lieu. À regarder de près depuis les
   dernières corrections : le logo « Plans » et « Legal » posés juste au-dessus de la
   feuille (à mi-hauteur comme repliée) ; les lieux dessinés avec les épingles de
   l'application (croissant, arche, point, étoile), la pointe sur le lieu, l'épingle touchée
   qui grossit avec un anneau, sans bulle ; plus de commerces ni de restaurants, mais encore
   les stations, les parcs, les hôpitaux, les universités et les aéroports ; un recentrage
   qui garde le zoom (pas de recul progressif) ; la carte qui ne glisse pas toute seule
   quand on monte ou descend la feuille. Si elle pose problème,
   *Réglages › Fond de carte › OpenStreetMap* remet l'ancienne carte ; l'application y
   revient d'elle-même si la carte d'Apple ne démarre pas ;
2. **la feuille de l'écran Carte** : la tirer par son en-tête entre ses trois hauteurs,
   vérifier qu'elle se pose juste au-dessus de la barre d'onglets et que le champ de
   recherche reste visible quand elle est repliée ;
3. **la barre d'onglets et les grands titres** (Prières, Réglages), en mode clair et sombre.
   En cas de souci, `EXPO_PUBLIC_TABS=js` dans `.env` remet les onglets dessinés par
   l'application ;
4. le retour dans l'application après un passage par l'application d'itinéraire (la carte
   doit réapparaître là où elle était) ;
5. l'ajout d'un lieu : choix de la position (l'épingle se soulève pendant le déplacement ;
   le lieu enregistré doit être exactement sous sa pointe, et la carte doit s'ouvrir avec
   votre position sous l'épingle), puis formulaire avec le clavier ouvert (le champ en cours
   et le bouton restent visibles) ;
6. la demande de position, puis la boussole de la qibla : le cadran doit tourner sans
   à-coups, avec une vibration légère quand le téléphone fait face à la qibla ;
7. le bas des écrans sur un iPhone sans bouton d'accueil (rien ne doit passer sous la barre).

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
| `EXPO_PUBLIC_TILE_URL` et associées | Fournisseur du fond de carte OpenStreetMap (voir ci-dessous) : Android, web, et iPhone quand la carte d'Apple n'est pas utilisée. |
| `EXPO_PUBLIC_TABS` | `js` remet sur téléphone la barre d'onglets dessinée par l'application, si la barre native du système pose problème. À laisser vide sinon. |

Ces valeurs sont intégrées à l'application et donc publiques : n'y mettez aucun secret.

## Avant de publier

L'application est fonctionnelle, mais une publication sur les stores demande encore ceci :

1. **Tester sur de vrais téléphones** (voir plus haut) et corriger ce qui en ressort.
2. **Un fond de carte autorisé.** Le serveur d'OpenStreetMap utilisé par défaut est un
   service bénévole réservé au développement et aux usages légers ; il peut bloquer une
   application publiée. Choisissez un fournisseur de tuiles « raster » (plusieurs ont une
   offre gratuite avec clé : vérifiez leurs conditions pour un usage commercial) et
   renseignez `EXPO_PUBLIC_TILE_URL` et `EXPO_PUBLIC_TILE_ATTRIBUTION`. Sur iPhone, le fond
   de carte est normalement celui de Plans d'Apple (inclus dans iOS, sans clé) : ce point
   concerne Android, le web et la carte de repli de l'iPhone.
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
- **Carte de l'iPhone** : Plans d'Apple par défaut, parce qu'elle est bien plus fluide que
  la carte OpenStreetMap affichée dans une page web. Contrepartie : sur iPhone, c'est Apple
  qui reçoit les zones affichées (c'est dit dans la page « Confidentialité »), et chacun peut
  revenir à OpenStreetMap dans les réglages. Sur Android, la carte reste OpenStreetMap : la
  carte native y serait celle de Google, qui demande une clé d'API à créer chez Google.
  Sur la carte d'Apple, les lieux gardent les épingles de l'application (les mêmes dessins
  que sur les autres cartes, en images), et les commerces d'Apple sont masqués pour qu'on
  voie les lieux de prière ; restent les repères utiles (transports, parcs, hôpitaux,
  universités, aéroports — là où se trouvent souvent les salles de prière). Limite connue :
  VoiceOver ne lit pas le nom d'une épingle sur cette carte (la bibliothèque n'offre pas de
  moyen de le donner sans faire apparaître une bulle) ; la liste de la feuille, elle, se lit.
- **Ville par défaut** quand la position est inconnue : la grande ville francophone du pays
  du téléphone, Montréal sinon (`src/features/location/default-center.ts`).

## Limites connues

- Sur la carte d'Apple, les marqueurs proches ne sont pas regroupés : au-delà de 500 lieux à
  l'écran, seuls les plus proches du centre sont dessinés. La carte ne pivote pas (le nord
  reste en haut).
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
npm run build:pins   # redessiner les épingles de la carte d'Apple (après un changement de dessin ou de couleur)
npm run demo         # refilmer la visite du README (après build:web ; demande Playwright et ffmpeg)
npm run format       # remettre le code en forme
```

Les commandes `e2e` demandent Playwright (`npm i -D playwright`, puis
`npx playwright install chromium`). `e2e:community` et `test:db` demandent en plus
PostgreSQL 15 ou plus récent installé sur la machine (`initdb`, `pg_ctl`, `psql`,
`pgbench`) ; ils créent une base temporaire et la suppriment à la fin.

## Organisation du code

```
src/app/                 écrans (un fichier = un écran)
src/components/          composants d'interface (ui/ : le système de design ; navigation/ :
                         onglets et en-têtes ; map/, place/, prayer/, form/, settings/)
src/theme/               couleurs, typographie, formes, ressorts d'animation
src/features/map/        la carte : Plans d'Apple sur iPhone, Leaflet ailleurs (WebView sur
                         Android, iframe sur le web) et en repli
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
(licence ODbL). Carte : Plans d'Apple (MapKit, via
[react-native-maps](https://github.com/react-native-maps/react-native-maps)) sur iPhone,
[Leaflet](https://leafletjs.com) ailleurs. Horaires :
[adhan](https://github.com/batoulapps/adhan-js). Recherche de villes : Photon, par komoot.
