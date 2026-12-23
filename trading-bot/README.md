# Bot de trading — crypto au comptant, et un labo virtuel multi-actifs

Un bot simple et vérifiable qui suit les tendances sur le bitcoin (ou un autre
actif) : il achète quand le prix sort par le haut de sa fourchette récente, se
protège avec un stop, et reste en liquidités le reste du temps.

Autour de lui, un **labo virtuel** fait concourir 13 bots sur trois classes
d'actifs (crypto, actions et ETF, forex) et cinq stratégies classiques, avec
une période de test jamais vue lors du choix. Le vrai bot y tourne aussi sur
une **plateforme virtuelle**, jour après jour, comme sur un compte réel.

* **Un seul code pour tout** : la stratégie testée en backtest est exactement
  celle qui tourne en papier et en réel. Un test vérifie que le mode papier,
  rejoué bougie par bougie, passe les mêmes ordres aux mêmes prix que le
  backtest.
* **Prudent par construction** : spot uniquement, jamais de vente à découvert
  ni d'effet de levier. Sur Kraken, le stop reste posé chez la plateforme en
  permanence ; un coupe-circuit coupe tout en cas de perte anormale, et un
  ordre dont la réponse s'est perdue est retrouvé par son identifiant, jamais
  renvoyé.
* **Parcours Kraken testé de bout en bout, stops compris, sur une
  plateforme simulée** qui imite ccxt ; contre la vraie API de Kraken, seule
  la lecture des prix a été essayée, jamais un ordre (voir « Limites
  connues »). Les autres plateformes de ccxt (Coinbase, NDAX,
  Bitstamp…) fonctionnent avec un stop vérifié par le bot à chaque bougie
  (voir « Choisir une plateforme »).
* **Une ou plusieurs cryptos** : un bot seul, ou un portefeuille de bots sur
  un même compte, lancé toutes les 15 minutes par le planificateur de la
  machine (installateurs et modèles fournis pour Linux, macOS et Windows).
* **Un message par jour sur le téléphone** (Telegram, facultatif) :
  position, stop, gain ou perte, et le niveau de prix qui déclencherait le
  prochain achat ou la sortie.
* **Un labo honnête** : stratégies choisies sur le passé, jugées sur une
  période que le choix n'a jamais vue, coûts propres à chaque classe d'actifs.

> ⚠️ **À lire avant tout.** Ce n'est pas un conseil financier. Le trading
> automatisé peut faire perdre tout ou partie du capital engagé, et les
> résultats passés ne garantissent rien. Commencez **en papier** pendant au
> moins un à deux mois (de quoi vérifier que tout fonctionne, pas que la
> stratégie gagne), puis en réel avec une petite somme que vous pouvez
> perdre. Créez une clé API **sans droit de retrait**.

**Pour démarrer vite** : le guide court [DEMARRAGE.md](DEMARRAGE.md) installe
le bot en papier, sans clé API, en une quinzaine de minutes.

---

## Ce que dit la recherche, et les choix qui en découlent

| Constat | Choix dans le bot |
|---|---|
| En crypto, l'effet le plus robuste relevé par les études est le *momentum en série temporelle* (ce qui monte tend à continuer). Il se concentre dans les phases haussières ; vendre à découvert y perd le plus souvent. | Suivi de tendance, **long uniquement**. |
| Les frais et le glissement détruisent les stratégies qui tradent souvent. Depuis juillet 2026, au premier palier, Kraken facture 0,40 % pour un ordre qui attend dans le carnet et 0,80 % pour un ordre au marché, celui du bot. | **Bougies journalières** : environ 3 allers-retours par an. Le backtest compte 0,80 % de frais plus 0,05 % de glissement par ordre. |
| Le sur-ajustement est le piège n° 1 : des paramètres optimisés sur le passé brillent en backtest puis déçoivent. | Peu de règles, **paramètres classiques choisis avant les tests** (55/20, le système « turtle »), validation *walk-forward*. |
| Le biais d'anticipation (utiliser un prix pas encore connu) fausse beaucoup de backtests. | Décision à la clôture et exécution à l'ouverture suivante. Des tests automatiques vérifient que modifier l'avenir ne change rien au passé. |
| Réduire l'exposition quand la volatilité monte améliore le rapport rendement/risque. | Taille de position par **volatilité cible**. |
| Le suivi de tendance a fonctionné sur plus d'un siècle et 67 marchés (actions, obligations, devises, matières premières), surtout pendant les crises (Hurst, Ooi et Pedersen, AQR). | Labo : **momentum 12 mois** et canal de Donchian sur toutes les classes d'actifs. |
| La moyenne mobile de 10 mois (Faber) réduit les grosses pertes sur actions, mais rate une partie des hausses. | Labo : filtre **moyenne 200 jours**, revu chaque mois. |
| Le RSI(2) de Connors (achat des replis dans une tendance haussière) a peu de preuves indépendantes hors échantillon. | Labo : testé, sans traitement de faveur. |
| Sur le forex, le suivi de tendance s'est nettement affaibli depuis les années 2010. | Labo : testé quand même, avec un seuil minimal pour être retenu. |

Pourquoi ne pas utiliser Freqtrade, Hummingbot ou Jesse ? Ce sont de bons
outils, mais lourds : Freqtrade pour la stratégie générale, Hummingbot pour la
tenue de marché, Jesse pour la recherche (son trading réel est payant sur la
plupart des plateformes). Ici, tout le code tient dans une trentaine de
fichiers lisibles. Une stratégie validée ici pourra être portée vers
Freqtrade plus tard si besoin.

## La stratégie par défaut : cassure de canal de Donchian

1. **Entrée** : la clôture du jour dépasse le plus haut des 55 jours précédents.
2. **Sortie** : un stop au plus bas des 20 derniers jours, remonté chaque jour
   et jamais redescendu.
3. **Taille** : on vise une volatilité annuelle de 50 %. Si le bitcoin bouge à
   80 % par an, on investit environ 62 % du capital ; jamais plus de 100 %.

Une seconde stratégie, `trend` (croisement de moyennes exponentielles et stop
suiveur en ATR), est fournie pour comparaison, et `buy_hold`
(achat-conservation) sert de référence.

## Résultats du backtest

Données : archives publiques Binance, bougies journalières, du 11 octobre 2017
au 17 décembre 2026. Frais de 0,80 % (Kraken, ordre au marché) et glissement de
0,05 % sur chaque ordre.

| | BTC Donchian | BTC achat-conservation | ETH Donchian | ETH achat-conservation |
|---|---:|---:|---:|---:|
| Rendement annualisé | **31,3 %** | 27,4 % | **26,1 %** | 18,3 % |
| Ratio de Sharpe | **1,05** | 0,70 | **0,88** | 0,63 |
| Perte maximale | **39,2 %** | 83,2 % | **38,0 %** | 94,0 % |
| Temps investi | 34 % | 100 % | 30 % | 100 % |
| Allers-retours (9 ans) | 24 | — | 25 | — |

BTC, année par année :

| | 2018 | 2019 | 2020 | 2021 | 2022 | 2023 | 2024 | 2025 | 2026* |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Donchian | −22 % | +113 % | +86 % | +58 % | −13 % | +19 % | +63 % | −10 % | −14 % |
| Achat-conservation | −73 % | +94 % | +302 % | +60 % | −64 % | +156 % | +121 % | −6 % | −49 % |

\* 2026 : jusqu'au 17 décembre.

**Validation walk-forward** (BTC, janvier 2021 à janvier 2026, cinq années de
test jamais vues ; les trois partent en liquidités le 15 janvier 2021, paient
leurs propres entrées et forment chacune un seul compte sur les cinq ans) :

| | Paramètres fixes 55/20 | Paramètres ré-optimisés chaque année | Achat-conservation |
|---|---:|---:|---:|
| Rendement annualisé | 11,0 % | 2,5 % | **19,3 %** |
| Ratio de Sharpe | 0,53 | 0,23 | **0,59** |
| Perte maximale | **30,1 %** | 55,9 % | 76,6 % |

### Lecture honnête de ces chiffres

* Le bot **ne bat pas l'achat-conservation pendant les fortes hausses** (2020,
  2023, 2024) : il n'est investi qu'un tiers du temps, souvent partiellement.
  Son intérêt est d'**éviter les krachs** (2018, 2022, 2026). Sur neuf ans, le
  rendement est voisin, pour une perte maximale divisée par deux.
* **Sur 2021-2026, l'achat-conservation a fait mieux en rendement et en
  Sharpe** (walk-forward) ; le bot n'y garde que l'avantage de la perte
  maximale (30 % contre 77 %). Sur une période donnée, le suivi de tendance
  peut rester derrière.
* **Optimiser les paramètres sur le passé dégrade les résultats** (voir le
  walk-forward). C'est la signature du sur-ajustement. Gardez des paramètres
  ronds et classiques, et ne les retouchez pas après chaque mauvaise passe.
* Les paramètres voisins (entrée 20 à 150, sortie 20 à 60) donnent tous des
  Sharpe entre 0,71 et 0,94 sur BTC, mesurés sur la même période (depuis le
  14 janvier 2018). C'est un plateau, pas un pic isolé, ce qui est bon signe.
  Une sortie plus rapide (10 jours) fait nettement moins bien : Sharpe de
  0,38 à 0,68.
* Les frais comptent, mais modérément à ce rythme : le Sharpe BTC passe de
  1,17 avec 0,10 % de frais à 1,12 avec 0,40 % et 1,05 avec 0,80 %.
* Mi-décembre 2026, la stratégie BTC est en recul d'environ 33 % depuis son
  sommet de décembre 2024, et hors du marché depuis un stop le 15 octobre
  2026. Des périodes creuses de plus d'un an sont normales pour ce type de
  système.
* Un backtest n'est qu'un indice. Les données Binance en USDT ne sont pas
  exactement les prix Kraken en USD ou CAD, et les exécutions réelles
  différeront un peu.

Pour reproduire ces chiffres, voir « Utilisation ». La commande `backtest
--report` produit un rapport HTML avec courbes et tableaux.

---

## Le labo virtuel : 13 bots, trois classes d'actifs

`python -m tradebot lab` lit `lab.yaml` et fait tourner un bot par marché :

| Classe | Marchés | Données | Coûts par ordre |
|---|---|---|---|
| Crypto | bitcoin, ether | Binance, depuis août 2017 | 0,80 % de frais (Kraken, ordre au marché) + 0,05 % de glissement |
| Actions et ETF | S&P 500 (SPY), Nasdaq 100 (QQQ), petites capitalisations (IWM), obligations américaines 20 ans (TLT), or (GLD) | Yahoo Finance, ajustés des dividendes, depuis 2005 | 0,02 % + 0,03 % |
| Forex | EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CAD, USD/CHF | Réserve fédérale (H.10), depuis 1990 | 0,005 % + 0,01 %, plus 1 % par an de portage |

**Les règles, fixées avant de lancer le moindre calcul :**

1. Chaque bot essaie les stratégies candidates de sa classe, avec leurs
   réglages publiés : canal de Donchian 55/20, momentum 12 mois, moyenne
   200 jours (Faber), RSI(2) de Connors, achat-conservation. Sur le forex,
   les stratégies sont acheteuses **et** vendeuses.
2. Il garde celle qui a le meilleur ratio de Sharpe **avant le 1er janvier
   2019**, toutes mesurées sur la même période (à partir du jour où la plus
   lente à démarrer peut agir), s'il a au moins trois ans d'historique ;
   sinon, un choix a priori.
3. Si même la meilleure fait moins de 0,3 de Sharpe, le bot reste en
   liquidités.
4. On juge sur **2019 → décembre 2026**, une période que le choix n'a
   jamais vue (jusqu'au 30 décembre 2025 seulement pour les obligations
   20 ans et l'or, dont les données s'arrêtent là).

### Résultats sur la période de test (2019 → 2026)

| Bot | Stratégie retenue | Sharpe sélection | Sharpe test | Rendement/an | Perte max | Achat-conserv. : rdt/an, perte max |
|---|---|---:|---:|---:|---:|---:|
| Bitcoin | Donchian 55/20 (a priori) | — | **1,02** | +30,1 % | 33,6 % | +36,8 %, 76,6 % |
| Ether | Donchian 55/20 (a priori) | — | **0,83** | +24,3 % | 38,0 % | +35,0 %, 79,3 % |
| S&P 500 | Moyenne 200 jours | 0,70 | 0,45 | +6,2 % | 33,7 % | +16,0 %, 33,7 % |
| Nasdaq 100 | Momentum 12 mois | 0,73 | 0,79 | +11,5 % | 19,1 % | +21,1 %, 35,1 % |
| Petites capitalisations | Momentum 12 mois | 0,46 | 0,21 | +1,8 % | 24,1 % | +10,4 %, 41,1 % |
| Obligations 20 ans (jusqu'au 30/12/2025) | Achat-conservation | 0,47 | −0,03 | −1,8 % | 48,4 % | (identique) |
| Or (jusqu'au 30/12/2025) | Momentum 12 mois | 0,45 | **1,09** | +14,0 % | 20,7 % | +18,6 %, 22,0 % |
| EUR/USD | Donchian (achat/vente) | 0,38 | −0,52 | −2,9 % | 24,4 % | — |
| USD/JPY | Momentum 12 mois (achat/vente) | 0,32 | 0,35 | +2,5 % | 14,7 % | — |
| GBP/USD, AUD/USD, USD/CAD, USD/CHF | liquidités (Sharpe −0,17 à 0,19 avant 2019) | | | | | |

Les bots retenus forment un portefeuille revu chaque mois, comparé à deux
références :

| Pendant le test | Rendement/an | Volatilité | Sharpe | Perte max |
|---|---:|---:|---:|---:|
| Bots, parité de risque (méthode fixée à l'avance) | +5,4 % | 6,7 % | 0,81 | **12,4 %** |
| Bots, poids égaux (pour comparaison) | +10,3 % | 8,8 % | **1,17** | 16,0 % |
| S&P 500, achat-conservation | **+16,0 %** | 19,4 % | 0,87 | 33,7 % |
| 60/40 actions/obligations (jusqu'au 30/12/2025) | +9,9 % | 12,5 % | 0,82 | 27,5 % |

Le 60/40 s'arrête avec les données d'obligations : une référence à poids
fixes n'est pas recomposée avec ce qui reste. Dans les portefeuilles de bots,
la part des obligations et de l'or va aux autres bots à la révision suivante.

### Ce qu'on en retient

* **Crypto : le suivi de tendance est la meilleure stratégie testée.** Sur
  bitcoin, Donchian garde l'essentiel du rendement de l'achat-conservation
  (30 % contre 37 % par an, frais Kraken compris) avec une perte maximale de
  34 % au lieu de 77 %.
  Réserve : ce choix a été fait a priori, mais en connaissant déjà
  l'historique ; ce n'est pas un test parfaitement aveugle.
* **Actions : dans le marché haussier de 2019-2026, rien n'a battu
  l'achat-conservation en rendement.** Les filtres de tendance réduisent les
  pertes (Nasdaq : 19 % au lieu de 35 %) mais coûtent de 45 à 83 % du gain
  annuel. Le filtre mensuel n'a pas évité le krach éclair de mars 2020 sur le
  S&P 500 : trop rapide pour une revue mensuelle.
* **Choisir sur le passé, c'est fragile.** Sur les cinq ETF, la stratégie
  retenue n'a jamais été la meilleure en test (pour l'or, le momentum
  12 mois retenu fait 1,09 de Sharpe en test, l'achat-conservation 1,16).
  D'où l'intérêt de règles simples et d'attentes modestes.
* **Forex : à éviter avec ces stratégies.** Les données n'ont qu'un cours
  par jour : un stop franchi est exécuté à ce cours, pas à son niveau
  (hypothèse prudente). Deux bots seulement passent alors la sélection.
  EUR/USD a perdu (−2,9 % par an) et USD/JPY a peu gagné (+2,5 % par an,
  Sharpe 0,35), comme l'annonçaient les études récentes ; les quatre paires
  écartées n'auraient rien rapporté non plus.
* **RSI(2) de Connors** : jamais retenu. Sur les ETF, pertes faibles (6,5 à
  11,8 % au plus) pour un rendement de 0 à 4 % par an : peu convaincant après
  coûts. Sur la crypto, il fait environ trois fois plus d'allers-retours que
  Donchian, et les frais Kraken au marché le mettent en perte : de −5 à −6 %
  par an, jusqu'à 47 % de perte maximale sur bitcoin et 61 % sur ether (sur
  bitcoin, +0,5 % par an avec 0,40 % de frais).
* **Diversifier aide** : les bots crypto, actions, or et forex sont peu
  corrélés. Les poids égaux donnent le meilleur Sharpe (1,17) avec 16 % de
  perte maximale ; mais on ne peut pas choisir la méthode après coup. La
  parité de risque, fixée à l'avance, a donné trop de place au forex (37 % en
  moyenne) et aux bots souvent hors du marché, peu volatils mais dont le
  capital dort.

### Le vrai bot sur la plateforme virtuelle

`tradebot/virtual.py` imite une plateforme ccxt : bougies révélées au fil du
temps, soldes libres et réservés, ordres au marché avec frais et glissement,
**stops posés chez la plateforme qui se déclenchent seuls**, minimums d'ordre
et pannes simulées. Le programme réel (`Trader` et courtier réel) y a été
rejoué chaque jour de 2019 à 2026, pour les sept bots acheteurs :

* ordres comparés un à un à ceux du backtest (même sens, même jour
  d'exécution, même nature, montant à 1 % du capital près, prix à 0,1 % près) :
  ether (60 ordres) et S&P 500 (15) **identiques** ; bitcoin 56 sur 57,
  Nasdaq 22 sur 24, petites capitalisations 17 sur 20, or 13 sur 15 (jusqu'au
  30/12/2025). Les autres ordres sont décalés de quelques jours ou d'un
  montant un peu différent, surtout des rééquilibrages : le vrai bot garde
  une petite marge pour les frais à l'achat. Son capital reste à moins de 1 %
  de celui du backtest (423 stops posés ou déplacés pour bitcoin) ;
* obligations 20 ans : le **coupe-circuit** a tout vendu à −45,7 % en octobre 2023,
  puis arrêté le bot comme prévu. Ce garde-fou, réglé pour la crypto, a ici
  figé la perte avant le rebond (−3,5 % par an au lieu de −1,9 %).

Le tableau de bord (`reports/labo.html`) montre tout cela : courbes,
tournoi détaillé, corrélations, répartition du portefeuille, simulation.

## Au-delà du bitcoin : le test sans biais du survivant

Le bot n'avait été jugé que sur le bitcoin et l'ether, les deux plus grands
survivants. Juger une stratégie sur les gagnants que l'on connaît aujourd'hui
gonfle les résultats : c'est le **biais du survivant**. `python -m tradebot
universe` refait donc le test comme on aurait pu le faire à l'époque. Au
1er janvier de chaque année de 2019 à 2024, il prend jusqu'à 20 cryptos, les
plus échangées sur Binance le mois précédent (hors stablecoins et jetons à
effet de levier ; 19 seulement fin 2018), **perdantes comprises** : Terra
(LUNA) effondrée, Bitcoin SV retirée de la cote, d'autres renommées ou
abandonnées. Les réglages restent ceux du bot (55/20), sans aucun ajustement.
Les coûts sont ceux de Kraken (0,85 % par ordre).

Deux paniers sont comparés. Celui du bot répartit le capital à parts égales
entre les cryptos encore cotées, revues chaque mois. L'**achat-conservation**
achète les mêmes cryptos à parts égales au départ, puis n'y touche plus ; une
crypto retirée de la cote est vendue une fois, à son dernier cours.

| Départ le 1er janvier | Bot : rdt/an | Bot : perte max | Bot : Sharpe | Achat-conservation : rdt/an | Perte max | Sharpe |
|---|---:|---:|---:|---:|---:|---:|
| 2019 (19 cryptos) | +17,2 % | **30,5 %** | **0,87** | **+29,7 %** | 78,7 % | 0,73 |
| 2020 | +18,7 % | **32,8 %** | **0,98** | **+32,9 %** | 78,8 % | 0,76 |
| 2021 | +11,3 % | **33,2 %** | **0,67** | **+12,4 %** | 83,0 % | 0,52 |
| 2022 | **+12,1 %** | **22,3 %** | **0,77** | −12,8 % | 75,3 % | 0,01 |
| 2023 | +10,4 % | **21,6 %** | **0,66** | **+12,0 %** | 65,9 % | 0,49 |
| 2024 | **+4,4 %** | **19,7 %** | **0,37** | −22,5 % | 72,2 % | −0,07 |

Données jusqu'au 30 novembre 2026. Détail crypto par crypto, courbes et
autres stratégies : `reports/univers.html`.

* **L'achat-conservation rapporte plus dans 4 départs sur 6** (2019, 2020,
  2021, 2023). Le bot ne fait mieux que si le départ est suivi d'un
  effondrement : 2022 (+12,1 % par an contre −12,8 %) et 2024 (+4,4 % contre
  −22,5 %).
* **Son avantage, c'est le risque.** Perte maximale du panier de 20 à 33 %,
  contre 66 à 83 % ; ratio de Sharpe meilleur à chaque départ. Crypto par
  crypto, sur 119 cas (64 cryptos différentes, 6 départs), sa perte maximale
  est plus faible **dans tous les cas** : médiane de 32 à 47 % selon le
  départ, contre 80 à 95 %.
* Son ratio de Sharpe n'est meilleur que pour 72 cas sur 119. Sur une crypto
  isolée, il se trompe souvent : c'est le panier qui lisse.
* Un panier à parts égales **revues chaque mois, sans stratégie**, fait moins
  bien que l'achat-conservation dans 5 départs sur 6 (de −34,0 à +33,4 % par
  an, perte maximale de 79 à 87 %) : chaque mois, il vend une part des
  gagnantes pour racheter les perdantes. Une version antérieure de ce guide le présentait,
  à tort, comme l'achat-conservation.
* Les autres stratégies du labo ont un ratio de Sharpe plus faible que le bot
  à chaque départ : momentum 12 mois de −0,7 à +17,6 % par an (il rapporte
  plus que le bot en 2021 seulement), moyenne 200 jours avec des pertes
  maximales de 62 à 81 % (elle rapporte plus que le bot en 2020 seulement),
  RSI(2) en perte à chaque départ.
* Les rendements du bot sont plus faibles pour les départs récents (+4,4 %
  par an depuis 2024). Il gagne peu quand aucune tendance ne dure, et ses
  frais restent dus.
* Limites : prix des paires en USDT de Binance, proches de ceux de Kraken en
  dollars mais pas identiques. Une crypto qui disparaît est supposée vendue à
  son dernier cours, ce qui est optimiste en cas d'arrêt brutal. Les réglages
  55/20 ont été choisis avant ce test, mais en connaissant l'histoire du
  bitcoin.

### Combien de cryptos ?

Même test, mais le panier du bot ne garde que les N premières cryptos du
classement de chaque départ (les plus échangées le mois précédent, choisies
à la date du départ) : N = 1, c'est le bitcoin seul, N = 2 le bitcoin et
l'ether, à chaque départ. Deux façons de partager le capital, revues chaque
mois, frais compris : à parts égales, ou à l'inverse de la volatilité du
cours de chaque crypto sur 90 jours. Règle fixée avant de mesurer (dans
`univers.yaml`) : on retient le plus petit N dont le ratio de Sharpe médian
sur les 6 départs est à 0,05 près du meilleur, sans pire perte maximale de
plus de 5 points au-dessus ; même règle entre les deux façons de partager,
parts égales préférées.

Première mesure, parts égales remises à niveau chaque mois :

| Cryptos (parts égales) | Rdt/an médian | Pire rdt/an | Sharpe médian | Pire Sharpe | Pire perte max | Achat-conservation : Sharpe médian, pire perte max |
|---|---:|---:|---:|---:|---:|---:|
| 1 (bitcoin) | +11,7 % | +5,6 % | 0,55 | 0,35 | 33,6 % | 0,65, 76,6 % |
| 2 (+ ether) | +15,3 % | +7,7 % | 0,70 | 0,44 | 33,8 % | 0,62, 77,8 % |
| **3** | **+16,6 %** | +4,4 % | **0,78** | 0,31 | **32,5 %** | 0,59, 85,5 % |
| 5 | +12,5 % | +4,9 % | 0,66 | 0,33 | 39,9 % | 0,56, 81,1 % |
| 10 | +10,6 % | **+8,1 %** | 0,64 | **0,53** | 39,7 % | 0,60, 81,0 % |
| 20 | +11,7 % | +4,4 % | 0,72 | 0,37 | 33,2 % | 0,50, 83,0 % |

| Départ le 1er janvier | Bitcoin seul : rdt/an, perte max, Sharpe | Bitcoin et ether | 3 cryptos (la 3e) |
|---|---|---|---|
| 2019 | +30,4 %, 33,6 %, 1,03 | +28,9 %, 33,8 %, 1,05 | +27,2 %, 32,5 %, 1,10 (XRP) |
| 2020 | +21,4 %, 33,6 %, 0,82 | +26,4 %, 33,8 %, 0,99 | +23,3 %, 31,2 %, 0,95 (MATIC) |
| 2021 | +12,5 %, 33,6 %, 0,57 | +15,9 %, 33,8 %, 0,71 | +16,6 %, 32,5 %, 0,81 (XRP) |
| 2022 | +5,6 %, 33,6 %, 0,35 | +7,7 %, 21,7 %, 0,44 | +4,4 %, 27,6 %, 0,31 (BNB) |
| 2023 | +10,9 %, 33,6 %, 0,53 | +14,8 %, 21,7 %, 0,69 | +16,7 %, 24,1 %, 0,76 (DOGE) |
| 2024 | +5,8 %, 33,6 %, 0,35 | +13,0 %, 19,1 %, 0,66 | +8,6 %, 25,5 %, 0,50 (SOL) |

* **Ajouter l'ether au bitcoin aide nettement** : meilleur Sharpe aux 6
  départs (médiane de 0,55 à 0,70), et une perte maximale de 19 à 22 % pour
  les départs 2022 à 2024, contre 33,6 %.
* **Diversifier au-delà : pas nettement.** Dans cette mesure, la règle retient
  3 cryptos à parts égales (0,78 de Sharpe médian contre 0,70), mais départ
  par départ, 3 cryptos ne battent le bitcoin et l'ether qu'à 3 départs sur 6
  (Sharpe moyen 0,74 contre 0,76), et le plus mauvais départ est moins bon
  (Sharpe 0,31 contre 0,44, +4,4 % par an contre +7,7 %). À partir de 5
  cryptos, rien de mieux (0,64 à 0,72).
* Partager à l'inverse de la volatilité ne fait pas mieux (au mieux 0,73 de
  Sharpe médian).
* Sur le bitcoin seul, l'achat-conservation a un meilleur Sharpe médian que
  le bot (0,65 contre 0,55), mais perd jusqu'à 77 % au lieu de 34 %. Dès
  deux cryptos, le bot a le meilleur Sharpe médian ; l'achat-conservation
  garde pourtant le meilleur rendement médian pour chaque N (bitcoin seul :
  +24,1 % par an contre +11,7 % ; 2 cryptos : +19,8 % contre +15,3 %).

**Comme le vrai portefeuille : 2 cryptos.** Le vrai portefeuille ne remet
jamais les parts à niveau : chaque bot garde celle reçue à son lancement, et
s'arrête s'il perd 45 % depuis son sommet (`max_drawdown_halt`). Deux
mesures ont été ajoutées après la première : l'une avec des parts jamais
revues, mais sans simuler ce coupe-circuit ; l'autre avec le vrai code,
coupe-circuit compris, mais rejoué seulement avec 1, 2 et 3 cryptos. La même
règle retient alors 2 cryptos dans les deux :

| Sharpe médian (pire départ) | Bitcoin seul | Bitcoin et ether | 3 cryptos | 3 mieux que 2 |
|---|---:|---:|---:|---:|
| Parts remises à niveau chaque mois (première mesure) | 0,55 (0,35) | 0,70 (0,44) | **0,78** (0,31) | 3 départs sur 6 |
| Parts jamais revues | 0,55 (0,35) | **0,68** (0,42) | 0,72 (0,28) | 2 sur 6 |
| Vrai code du portefeuille, rejoué jour par jour | 0,54 (0,34) | **0,67** (0,42) | 0,72 (0,21) | 2 sur 6 |

En gras, le nombre que retient la règle.

* Avec le vrai code, le bot de la 3e crypto s'arrête à 3 départs sur 6 (BNB,
  départ 2022 ; DOGE, 2023 ; SOL, 2024), jusqu'à une intervention. Ceux du
  bitcoin et de l'ether, jamais.
* Au plus mauvais départ (2022), il donne +7,0 % par an avec 2 cryptos et
  +2,1 % avec 3. Depuis 2024 : BTC et ETH, +12,5 % par an, perte maximale
  20 %, Sharpe 0,64 ; avec SOL en plus, +7,2 %, 22 %, 0,46.
* Six départs qui se chevauchent (celui de 2019 contient les années 2020 à
  2026) : des écarts de quelques centièmes de Sharpe ne prouvent rien.
* Taille des ordres : sur le bitcoin et l'ether, l'ordre médian du bot vaut
  83 % de sa part (petits ajustements, 1er décile : 24 %). Pour qu'il vaille
  au moins 3 fois l'ordre minimal (10 USD), il faut au moins 40 USD par bot.
  À 40 USD, 13 % des ordres (de petits ajustements) resteraient pourtant sous
  10 USD et seraient ignorés ; à 500 USD, aucun.
* Limite : la liste réelle est à revoir chaque année, alors que le test garde
  les cryptos d'un départ jusqu'à la fin.

Résultat : `portefeuille.recommande.yaml`, bitcoin et ether (voir
« 7. Plusieurs cryptos »).

---

## Les techniques des livres, testées

31 règles classiques (tendance, moyennes mobiles, momentum, MACD, RSI,
Bollinger, chandelier, tortues, Faber, Clenow, Antonacci, achats réguliers...)
ont été testées en décembre 2026 sur un compte moitié bitcoin, moitié ether,
frais de 0,80 % + 0,05 % compris, puis recalculées en grande partie avec un
second programme. Réglages des livres, écrits avant les résultats. Choix sur
juillet 2018 → 2021, jugement sur 2022 → 17 décembre 2026 :

| Depuis 2022 | Rendement/an | Perte maximale | Sharpe |
|---|---:|---:|---:|
| **Ce bot** (Donchian 55/20, stop en séance) | +7,1 % | **21,9 %** | 0,42 |
| Prix au-dessus de la moyenne 200 jours | +13,2 % | 33,6 % | 0,54 |
| La meilleure d'avant 2022 (9 canaux de Donchian) | +3,2 % | 17,5 % | 0,32 |
| Momentum 28 jours, revu chaque semaine (médiane des 7 jours de revue) | +6,4 % | 46 % | 0,35 |
| MACD 12/26/9 | −20,6 % | 69,7 % | −0,45 |
| Retour à la moyenne de Bollinger | −22,1 % | 72,9 % | −0,57 |
| Les 3 cryptos les plus fortes, revues chaque mois (jusqu'au 30 novembre) | −36,9 % | 90,3 % | −0,22 |
| Garder les deux cryptos | −7,6 % | 68,9 % | 0,13 |

* **19 règles sur 31 ont perdu de l'argent depuis 2022.** Aucune ne bat ce bot
  à la fois en rendement, en Sharpe et en perte maximale.
* **La meilleure du passé ne le reste pas** : les cinq premières d'avant 2022
  finissent 10e, 23e, 16e, 19e et 12e.
* **Les frais tuent les règles nerveuses** : acheter au plus haut de 10 jours
  passe de +10,6 % par an sans frais à −37,0 % avec.
* **Ces écarts ne sont pas prouvés** : l'erreur type d'un Sharpe sur cinq ans
  est d'environ 0,45. L'avance de la moyenne 200 jours sur le bot (+0,12) n'est
  pas distinguable du hasard. La date de fin compte aussi : jusqu'à
  l'automne 2025, garder les deux cryptos rapportait plus que le bot.

La moyenne 200 jours et une IA qui lit les nouvelles jouent maintenant contre
le bot, en argent fictif : règles et limites dans
[essai-papier/MATCH.md](essai-papier/MATCH.md).

## Améliorer le bot : ce qui marche et ce qui ne marche pas

Étude de décembre 2026, critères écrits avant les résultats, calculs refaits par
un second programme. Période de jugement : 2022 → 17 décembre 2026, avant impôt.

**Ce qui ne marche pas.** 99 configurations comparées au bot (42 idées, plus 57
réglages voisins et variantes de contrôle), aucune retenue :

* 16 variantes de réglages (canal, stop, volatilité visée, seuil de
  rééquilibrage, retour après un stop, mélange de vitesses) ;
* 10 filtres qui ne regardent pas le prix (financement des contrats à terme,
  positions ouvertes, volumes d'achat, bourse américaine, dollar...) ;
* 16 modèles d'apprentissage automatique : tous finissent derrière le bot, et
  devinent la bonne direction de 45 à 51 % du temps.

La moins mauvaise piste (rééquilibrer à 35 % d'écart au lieu de 20 %) gagne 1,4
point par an, mais une amélioration de cette taille est attendue par pur hasard
quand on essaie 99 choses. Elle n'est pas adoptée.

À part, 46 portefeuilles mêlant le bot, des actions et de l'or ont été essayés.
Placer l'argent en attente en actions ou en or fait monter la perte maximale à
environ 35 %, au-dessus de la limite fixée d'avance. La version en or a rapporté
plus que le bot, mais surtout grâce à la hausse exceptionnelle de l'or.

**Ce qui marche : payer moins de frais.** Même signal, seul le coût change :

| Coût par ordre, écart de prix compris | Gain par an | Perte maximale | Sharpe |
|---|---:|---:|---:|
| 0,85 % : Kraken, ordre au marché (réglage actuel) | +7,1 % | 21,9 % | 0,42 |
| 0,52 % : NDAX, d'après une mesure publiée | +8,9 % | 20,4 % | 0,50 |
| 0,44 % : NDAX, mesuré ici sur huit semaines | +9,4 % | 20,0 % | 0,52 |
| 0,25 % | +10,5 % | 19,2 % | 0,57 |
| Aucun frais | +11,9 % | 18,0 % | 0,63 |

**L'heure de décision compte peu, et la découper ne sert à rien.** Le bot décide à minuit UTC. Rejoué
aux 24 heures possibles depuis 2022, il gagne de 4,6 à 10,3 % par an (milieu 7,4 %) : minuit est 13e
sur 24, donc pas un coup de chance pour le gain. En revanche la perte maximale annoncée est un peu
flatteuse : 21,9 % à minuit, mais 20,5 à 27,3 % selon l'heure, 23,9 % au milieu. Partager l'argent
entre 2, 4 ou 24 heures n'a pas passé la règle fixée d'avance (1 point de perte en moins et 0,05 de Sharpe en
plus sur les deux périodes) : aucun des 6 découpages en quatre ne la passe. La meilleure heure n'est pas choisie : ce
serait choisir le hasard.

Deux façons de payer moins au Canada :

* **Un fonds coté à Toronto**, sans commission, que l'on peut placer dans un
  CELI : environ 3 points par an de mieux que Kraken en moyenne (entre 1 et 6 dans
  9 tirages sur 10 ; 3 aussi avec les vrais cours de Toronto depuis 2022). Mais une personne doit passer les ordres, une quinzaine par
  an, et rien ne protège entre deux soirées ni la fin de semaine. Un essai en
  argent fictif tourne à côté du bot : règles, chiffres et risques dans
  [essai-papier/FONDS.md](essai-papier/FONDS.md).
* **NDAX**, qui accepte un robot : environ 2 points par an. Mais pas d'argent réel
  pour l'instant : son autorisation est à vérifier. Voir « Choisir une plateforme ».

**À garder en tête** : le bot lui-même n'est pas prouvé gagnant depuis 2022.
Son gain annuel est compris entre −11 et +32 % (intervalle à 95 %), et
l'essentiel vient de l'année 2024. D'après les mêmes tirages, il reste environ
une chance sur quatre de finir cinq ans sans gain aux frais actuels, une sur
cinq chez NDAX, une sur sept avec les fonds en bourse.

Pour rejouer l'essai des fonds sur le passé :

```bash
python -m tradebot download --symbol BTCUSDT --timeframe 30m --start 2017-08 --out data/BTCUSDT-30m.csv
python -m tradebot download --symbol ETHUSDT --timeframe 30m --start 2017-08 --out data/ETHUSDT-30m.csv
python -m tradebot.fonds rejouer --debut 2022-01-01
```

(il faut aussi les bougies journalières, voir « Télécharger l'historique »).

## Chandelles, carnet d'ordres, day trading, GitHub : le grand test

Étude de décembre 2026, sur des données fines : bougies d'une minute depuis 2017
avec le volume des acheteurs et des vendeurs, carnets d'ordres depuis 2023,
positions ouvertes depuis 2020. Neuf recherches séparées, 12 336 réglages essayés
sur les années **avant 2025** seulement. Les 26 meilleures règles, toutes devant le
bot sur ce passé ou sur la partie où leurs données existent, ont ensuite passé un
seul examen sur janvier 2025 → 21 décembre 2026, règles et critères figés avant.
Le bitcoin y a perdu 52 % et l'ether 55 %.

| Famille (0,52 % par ordre) | Avant 2025 | À l'examen |
|---|---|---|
| Figures de chandelles (94 signaux) | Marteau, avalement, étoiles : rien, ou l'inverse du livre. Une très grosse bougie verte avec un gros volume annonce une suite | +8 et +15 % par an pour deux règles, mais 30 à 38 % de perte maximale ; −3 % pour la troisième |
| Carnet d'ordres | Vrai signal dans l'heure, mais 0,01 à 0,07 % par achat-revente, pour environ 1 % de frais | −16 à −32 % par an |
| Flux des ordres, foule | Faire l'inverse des petits comptes semblait marcher | −9 % par an ; +9 % mélangé au bot et aux krachs éclairs |
| Day trading des livres | Acheter les creux ne paie pas ; seules les cassures tenues longtemps paient | +1 à +7 % par an, avance fragile |
| IA qui combine tout | Un peu mieux que le bot | −6 à 0 % par an |
| 69 stratégies de GitHub | 54 gagnent sans frais, 17 avec 0,52 % par ordre | −7 et −3 % par an pour deux règles sur trois |
| Fiches « skills » pour IA et articles | Surtout du texte ; peu d'idées résistent aux frais | −9 à 0 % par an |
| Idées inventées pour l'occasion | La meilleure faisait +73 % par an | −1, +5 et +6 % par an ; la dernière repose sur les krachs éclairs |
| **Acheter les krachs éclairs** (deux règles, presque les mêmes jours) | Un rebond de quelques % par achat, avant frais | **+10 et +12 % par an**, dont l'essentiel en quelques jours |
| Ce bot | | +3,7 % par an, perte maximale 17,7 % |

* **Aucune des 26 règles n'est prouvée meilleure que le bot** : avec autant
  d'essais, les écarts restants peuvent venir du hasard.
* **La meilleure du passé ne le reste pas** : la règle vedette passe de +73 % par an
  avant 2025 à −0,9 % à l'examen.
* **« 100 % de trades gagnants » est un piège** : une stratégie très populaire
  obtient ce chiffre en ne vendant jamais à perte. Dans une version simplifiée, un
  achat d'ether y reste bloqué 1 063 jours, avec 92 % de baisse.
* **Une seule idée mérite un essai** : acheter juste après une chute brutale, avec
  l'argent que le bot n'utilise pas, et revendre 4 heures plus tard. Mais aux frais
  de Kraken, elle fait perdre de l'argent sur l'ensemble de 2018 à 2026 : +22,2 %
  par an contre +24,1 % pour le bot seul. Avec des frais deux fois plus bas, elle
  passe devant le bot. NDAX est moins cher, mais une partie de l'avantage s'y perd
  pendant la chute même. Elle tourne en argent fictif : règles, chiffres et risques dans
  [essai-papier/KRACH.md](essai-papier/KRACH.md).

La période 2025-2026 a servi : elle ne peut plus départager de nouvelles idées.
Seuls les mois à venir le peuvent.

```bash
python -m tradebot download --symbol BTCUSDT --timeframe 5m --start 2017-08 --out data/BTCUSDT-5m.csv
python -m tradebot download --symbol ETHUSDT --timeframe 5m --start 2017-08 --out data/ETHUSDT-5m.csv
python -m tradebot download --symbol BTCUSDT --timeframe 1h --start 2017-08 --out data/BTCUSDT-1h.csv
python -m tradebot download --symbol ETHUSDT --timeframe 1h --start 2017-08 --out data/ETHUSDT-1h.csv
python -m tradebot.krach rejouer --debut 2022-01-01
```

(il faut aussi les bougies journalières, voir « Télécharger l'historique »).

### Arbitrage et tenue de marché, sur des prix enregistrés en direct

701 relevés complets, un toutes les 30 secondes, pendant près de six heures dans la nuit du 23 décembre 2026 : meilleurs
prix de toutes les paires de Kraken et carnets de NDAX. Règles écrites avant de regarder les prix, frais d'un
particulier, au comptant, sans emprunt. **Aucune des deux idées n'est retenue.**

* **Arbitrage en triangle chez Kraken** (trois échanges à la suite, retour à la monnaie de départ, 2 267
  trajets) : **zéro occasion gagnante** pour 50 $ ou plus, même aux frais des très gros comptes (0,25 %). Sans aucun frais, il y en a
  presque toujours une, mais minuscule : 0,04 % au milieu, 0,36 % au mieux. Trois ordres en coûtent environ 2,4 %.
* **Acheter chez NDAX, vendre chez Kraken, ou l'inverse** (bitcoin, ether, SOL, XRP, USDT, USDC) : **zéro
  relevé gagnant**. Le meilleur moment perdait encore 0,39 % (USDC), et 0,82 % pour le bitcoin.
* **Tenue de marché** (afficher en même temps un achat et une vente pour gagner l'écart, comme le programme
  Hummingbot) : 97 paires choisies sur la première moitié de la nuit, jugées sur les vrais échanges de la
  seconde, 50 $ au plus par paire. **−67 $ en 2,9 heures**, et −25 $ même sans aucun frais : nos ordres sont surtout
  exécutés quand le prix est en train de partir du mauvais côté. Le calcul est pourtant généreux : nos ordres
  passent toujours en premier.
* **Limite** : une seule nuit, calme (le bitcoin a bougé de 1,2 %). Pendant un krach, les écarts s'ouvrent, mais les prix filent aussi plus vite.

### La blockchain et le « cycle du halving »

Des signaux qui n'existent pas en bourse, testés en décembre 2026 avec les données publiques de
Coin Metrics, un relevé par jour. Règles et critères écrits avant le calcul, 0,85 % par ordre, même
mise que le bot. 14 règles, trois réglages chacune : prix comparé au prix moyen payé par les
détenteurs (MVRV), puissance de calcul des mineurs, leurs revenus (Puell), nombre d'adresses
actives, entrées et sorties des plateformes, un vote de quatre signaux, et le bot filtré par
quatre d'entre eux.

* **Aucune ne bat le bot sur le bitcoin et sur l'ether avant 2022**, alors que la plupart de ces règles
  ont été inventées en regardant ces années-là. Sur le bitcoin, 2 des 14 le dépassent (Sharpe de 1,46 et
  1,55 contre 1,43, réglage du milieu), mais les deux font moins bien que lui sur l'ether (1,66 et 1,12,
  contre 2,00 ou 1,74 selon le réglage du bot). Trois règles n'existent que pour le bitcoin. Ici, « le bot »
  est une version simplifiée, calculée sur les clôtures.
* **L'examen 2022-2026 n'a donc pas été ouvert** pour ces données. Il reste disponible, sauf pour le prix
  moyen des détenteurs, déjà en partie regardé dans une autre étude.

**Le halving** (la création de bitcoins divisée par deux tous les quatre ans) est la règle la plus
partagée sur internet : acheter 500 jours avant, vendre 500 jours après.

| Achat | Vente | Multiplié par | Pire moment sous le prix d'achat |
|---|---|---:|---:|
| 17 juillet 2011 | 12 avril 2014 | 32 | −84 % |
| 25 février 2015 | 21 novembre 2017 | 34 | −11 % |
| 28 décembre 2018 | 23 septembre 2021 | 11,6 | −13 % |
| 7 décembre 2022 | 2 septembre 2025 | 6,6 | −3 % |

* Quatre fois sur quatre, donc, mais **quatre cas ne prouvent rien** : la règle a été trouvée après
  coup. En décalant les mêmes fenêtres, on fait encore mieux une fois sur treize sur les trois derniers
  cycles, et une fois sur trois en comptant aussi celui de 2011. Un décalage quelconque donnait déjà 3,7 fois
  la mise par cycle depuis 2015 : tout montait.
* Le gain baisse depuis 2015. Et en route, il a fallu supporter des chutes de 28 à 85 %.
* Le prochain halving est attendu vers avril 2028 : « 500 jours avant » tombe début décembre 2026. Mais
  aux trois derniers achats, le bitcoin était déjà 75 à 80 % sous son record ; fin décembre 2026, il est à
  62 %. C'est un argument de plus pour des achats réguliers et modestes, pas pour tout miser.

## Un robot pour la bourse : près de 40 ans de données, un examen caché

Étude de décembre 2026. Le bot ne connaît que la crypto : un robot ferait-il mieux
en bourse que « j'achète un fonds et je n'y touche plus » ? Quatre équipes sont
parties de règles publiées (lues surtout en résumé), en ont assemblé quelques-unes, et ont
essayé **2 463 réglages** sur les années **d'avant 2013** seulement (surtout 1989 à 2012) ;
2013-2026 était sous clé. Douze règles ont été figées, réécrites par deux contrôleurs qui
n'avaient que leur description (aucune décision différente), puis jugées une seule fois.
Tout est en dollars canadiens, dividendes compris, sans levier ni vente à découvert, 0,10 %
par ordre (0,25 % pour les secteurs américains), argent en attente à 0 %, avant impôt.

| Examen, janvier 2013 → 21 décembre 2026 | Par an | Perte maximale | Sharpe |
|---|---:|---:|---:|
| **Garder le S&P 500** | **+17,3 %** | 27,2 % | **1,04** |
| **Garder le monde** (45 % États-Unis, 25 % Canada, 25 % reste du monde, 5 % émergents) | +13,5 % | 29,3 % | 0,94 |
| S&P 500 avec frein (tendance d'un an cassée : on sort) | +13,8 % | 17,6 % | 1,03 |
| Monde avec frein, seulement après une alerte de récession | +11,3 % | 17,6 % | 0,95 |
| Monde avec frein | +9,6 % | 15,8 % | 0,95 |
| Les 4 meilleurs fonds sur 9, chaque mois | +11,0 % | 15,9 % | 0,90 |
| Plus de fonds en baisse, plus d'argent de côté (PAA) | +7,9 % | 9,1 % | 0,93 |
| Double momentum (Antonacci), moyenne de 12 durées | +10,0 % | 17,0 % | 0,85 |
| Trois mélanges inventés pour l'occasion | +9,1 à +10,4 % | 19 à 23 % | 0,81 à 0,90 |
| Secteurs près de leur plus haut, secteurs calmes, meilleures régions | +8,3 à +9,9 % | 16 à 20 % | 0,68 à 0,85 |

* **Aucune des 12 règles n'est retenue.** Il fallait gagner au moins autant que le fonds
  monde, perdre un tiers de moins et dépasser de 0,10 le meilleur Sharpe des deux fonds gardés.
  Deux règles ont la mention « protection » (moins de chutes, moins de gain) : les deux « monde
  avec frein ». Le S&P 500 avec frein protège aussi et gagne un peu plus que le monde, un cas que
  nos critères n'avaient pas prévu. Les neuf autres sont rejetées. Avant 2013, les 12 avaient un
  meilleur Sharpe que garder (0,77 à 1,02 contre 0,53) ; à l'examen, aucune ne dépasse celui du
  S&P 500 gardé.
* **Un robot de bourse est un frein, pas un moteur.** Posé sur un fonds, il perd moins au pire,
  mais gagne moins que ce même fonds : depuis 2013, 13,8 % au lieu de 17,3 % par an pour le
  S&P 500, 9,6 % au lieu de 13,5 % pour le monde.
* **Sur 1989-2026 entier, le frein coûte peu et protège beaucoup** : +11,2 % par an et 21 % de
  perte (25 % avec un jour de revue moyen), contre +11,7 % et 55 % en gardant le S&P 500, et +8,4 % et
  41 % avec 70 % de S&P 500 et 30 % d'argent. Mais la règle a été choisie sur 1989-2012 : ces
  années la flattent. Depuis 2013, ce mélange sans robot donnait +12,3 % et 19 %.
* **Les pertes maximales du tableau sont flatteuses.** La revue de fin février 2020 tombait juste
  avant le pire du krach. Avec les autres jours de revue, le S&P 500 avec frein perd de 19 à
  28 % ; neuf jours sur 21, il perd autant que garder. Même chose pour presque toutes les règles :
  la PAA passe de 9 à 14 %, le monde avec frein de 16 à 25 % (valeurs du milieu).
* **Attendre les creux rapporte moins.** De 1989 à 2012, chaque dollar versé tous les mois dans le
  fonds S&P 500 valait 2,09 $ à la fin. En gardant l'argent jusqu'à ce que le fonds soit 5 % sous son
  plus haut d'un an (vérifié en fin de mois) : 1,87 $. En attendant 10 % : 1,49 $. Le marché monte
  pendant que l'argent attend.
* **Autres pistes sans suite** : indice de la peur (VIX), « vendre en mai », fin de mois,
  veilles de fêtes, nuit contre jour (+9 % par an sans frais, −34 % par an avec), rachat après
  quelques jours de baisse, signaux « canari » de Keller sans obligations.
* **Limites** :
  * des articles sur les résultats d'après 2012 ont été lus : l'examen n'est pas totalement aveugle ;
  * les données anciennes viennent de fonds communs, et celles des secteurs jusqu'au bout. Les
    dividendes canadiens manquent avant 1999, ce qui abaisse un peu le fonds monde d'avant 2013 ;
  * 2013-2026 n'a pas connu de chute aussi longue que 2000-2002 ou 2008 : un frein y est désavantagé.
    En 2022 (−22 %), il a limité la perte à 14 %, puis raté le rebond : quand le S&P 500 est revenu à
    son sommet, le frein était encore 9 % plus bas ;
  * le dollar américain a monté de 2,7 % par an face au nôtre depuis 2013, ce qui peut s'arrêter. En
    dollars américains, garder le S&P 500 donne +14,1 % par an et 34 % de perte, le frein +9,8 % et 21 % ;
  * l'argent en attente ne rapporte rien ici. Payé au taux américain à 3 mois, il aurait donné au
    frein environ 0,4 point de plus par an depuis 2013, sans changer la conclusion ;
  * cette période a servi : elle ne peut plus départager de nouvelles idées.

Le frein et un simple fonds du monde entier tournent maintenant à côté du bot, en argent
fictif. C'est surtout un adversaire honnête pour le bot crypto : règles et limites dans
[essai-papier/BOURSE.md](essai-papier/BOURSE.md).

Pour rejouer le frein, depuis 2013 puis depuis 1989 :

```bash
python -m tradebot.bourse rejouer
python -m tradebot.bourse rejouer --debut 1989-04-03
```

### Une petite part de bot à côté d'un fonds monde

Personne ne devrait confier tout son argent au bot. Mais une petite part ? Test écrit d'avance :
le fonds monde ci-dessus, plus 10 % de bot ou 10 % de crypto gardée, remis à niveau une fois par
an, en dollars canadiens, frais de Kraken compris. Pour le bot, c'est la médiane de quatre
réglages voisins (40/15, 55/20, 70/25, 100/50).

| | 2018 → 2026 | Perte max | Sharpe | 2022 → 2026 | Perte max | Sharpe |
|---|---:|---:|---:|---:|---:|---:|
| Fonds monde seul | +12,3 %/an | 29,3 % | 0,80 | +12,2 %/an | 18,1 % | 0,88 |
| + 10 % de bitcoin gardé | **+16,3 %/an** | 30,3 % | 0,93 | **+13,6 %/an** | 21,8 % | 0,89 |
| + 10 % de bitcoin et d'ether gardés | **+16,5 %/an** | 31,0 % | 0,92 | +12,2 %/an | 22,6 % | 0,80 |
| + 10 % de bot | +13,8 %/an | **26,6 %** | **0,94** | +12,1 %/an | **16,8 %** | **0,92** |

* **Pas prouvé.** Le bot devait faire mieux, à chaque période, que la même crypto simplement gardée. De
  2018 à 2021, et sur le bitcoin seul depuis 2015, garder a fait mieux. Sur toute la période, le Sharpe
  est à égalité et le gain plus petit.
* **Ce qu'il apporte sur le passé : un ensemble un peu plus calme.** Il bouge presque sans lien avec la
  bourse (corrélation de 0,08, contre 0,3 pour la crypto gardée).
* **Depuis 2022, il n'a rien rapporté de plus** que le fonds seul.
* La perte maximale plus petite vient surtout des 10 % de fonds en moins : 10 % laissés en argent
  auraient fait à peu près pareil.
* À agitation égale (celle de 5 % de bitcoin gardé), on pouvait mettre environ 45 % de bot : +18,1 % par an
  contre +14,4 % depuis 2018, mais +11,1 % contre +13,0 % depuis 2022.
* Vérification ajoutée après coup : le choix des moments du bot bat 95 à 99 % des tirages au sort sur toute
  la période, mais seulement 71 à 93 % depuis 2022 selon le réglage. Ce n'est pas net. Et le bot a été
  choisi en regardant ces mêmes années.

**Et si le bot s'occupait aussi de l'or ?** Mêmes réglages, sans rien changer, sur l'or, l'argent
(le métal), les matières premières et les mines d'or, 0,15 % par ordre. **Rejeté** :

* en dollars américains, le bot sur l'or a fait +1,5 % par an de 2005 à 2017, contre +8,9 % en le gardant ;
  de 2018 à 2026, +7,8 % contre +11,8 %. Sur les trois autres, il a perdu de l'argent avant 2018 ;
* un panier moitié crypto (frais de Kraken), moitié métaux est plus calme : 14 % de perte maximale au lieu
  de 29 %, en dollars canadiens depuis 2018. Il gagne moins (+19,5 % par an au lieu de +25,1 %), mais plus depuis
  2022 (+13,8 % au lieu de +10,7 %). Et garder les métaux fait aussi bien que de les confier au bot ;
* c'est aussi un avertissement : la règle du bot n'est pas une recette universelle. Elle a marché
  sur la crypto, qui a eu d'immenses hausses.

### Acheter du bitcoin chaque mois : à date fixe, ou dans les creux ?

100 $ par mois pendant un an, puis on attend : que vaut chaque dollar versé trois ans après le
premier achat ? 99 dates de départ, d'octobre 2015 à décembre 2023, en dollars canadiens, 0,30 %
de frais, règles écrites avant le calcul. L'argent en attente compte dans le résultat.

| Règle | Au milieu | Pire cas | Bat « tout de suite » |
|---|---:|---:|---:|
| **Tout de suite, à date fixe** | **3,25 $** | 1,01 $ | |
| Seulement au-dessus de la moyenne de 200 jours | 3,00 $ | 0,97 $ | 23 % des départs |
| Tout de suite, moitié vendue au double | 2,58 $ | 1,01 $ | 15 % |
| Double sous la moyenne de 200 jours, moitié au-dessus | 2,45 $ | 0,93 $ | 30 % |
| Tout de suite, mais le bot décide quand sortir et rentrer | 2,41 $ | **1,17 $** | 41 % |
| Seulement 50 % sous le record | 1,95 $ | 0,52 $ | 39 % |
| Seulement sous la moyenne de 200 jours | 1,73 $ | 0,52 $ | 35 % |
| Seulement 30 % sous le plus haut d'un an | 1,51 $ | 0,40 $ | 29 % |

* **Aucune règle ne bat l'achat à date fixe**, ni sur un an ni sur trois ans de versements. Qui attend
  un creux rate le départ des hausses. (Avec trois ans de versements, le pire cas de l'achat à date fixe est
  0,85 $ pour 1 $ : on peut perdre.)
* **Vendre la moitié au double coûte du gain** (2,58 $ au lieu de 3,25 $) : c'est une règle de prudence,
  pas un moyen de gagner plus.
* **Limite importante** : le bitcoin a été multiplié par plus de cent sur ces années. Dans un marché qui
  stagne ou baisse longtemps, le résultat pourrait changer : ces années n'en contiennent pas. Et ces 99 départs se chevauchent : ils ne
  valent que trois ou quatre périodes vraiment différentes.
* **Le jour et l'heure n'ont pas d'importance.** 203 essais (jour du mois, jour de la semaine, heure ;
  bitcoin, ether, S&P 500 depuis 1988, monde depuis 1972), règle écrite avant : avantage d'au moins
  0,10 %, solide, et présent dans les deux moitiés. Rien en crypto. Un seul cas en bourse : la 20e séance
  du mois coûte 0,36 % de plus que la moyenne du mois, soit à peu près ce que le marché monte en
  deux semaines. Donc acheter dès que l'argent est là. Chaque semaine ou toutes les quatre semaines : moins de
  2 % d'écart sur la valeur finale.

## La grande recherche sur internet : 48 fiches, 29 stratégies testées

Le 23 décembre 2026, cinq agents ont fouillé chacun une partie d'internet : études sur la crypto, études sur
la bourse, sites de stratégies, communautés et robots IA, données originales (peur du marché, stablecoins,
économie). Ils avaient la liste de tout ce qui était déjà testé ici. Ils ont rapporté 48 fiches ; 29
stratégies étaient à la fois nouvelles, assez précises et faisables au comptant.

**La méthode.** Une stratégie publiée est toujours belle sur les années que son auteur a regardées. Chacune
est donc jugée **sur les années qui suivent sa publication**, avec les réglages de l'auteur. Liste, dates et
critères écrits avant le calcul ; 0,10 % par ordre en bourse, 0,85 % en crypto ; argent de côté non rémunéré.

**Aucune n'est retenue. Sur les 20 jugeables, aucune n'a gagné plus que le S&P 500 gardé (bourse) ou que
le bot (crypto).** Les 9 autres ont été publiées il y a moins de deux ans : trop tôt pour les juger.

| Stratégie | Jugée depuis | Règle : gain/an, pire baisse | Repère : gain/an, pire baisse |
|---|---|---:|---:|
| **Bourse, contre le S&P 500 gardé** | | | |
| [Plus d'actions quand le VIX est très haut](https://quantpedia.com/time-varying-equity-premia-with-a-high-vix-threshold/) | août 2023 | +11,5 %, 11,5 % | +16,4 %, 18,8 % |
| [Moins d'actions quand la volatilité est extrême](https://doi.org/10.1080/0015198x.2020.1790853) | oct. 2020 | +14,3 %, 22,3 % | +14,8 %, 24,5 % |
| [Tendance réglée par le VIX](https://alphaarchitect.com/vix-and-trend-following-the-killer-combo/) | oct. 2017 | +11,7 %, 21,9 % | +14,0 %, 33,7 % |
| [Rotation trimestrielle et courbe des taux](https://quantpedia.com/pragmatic-asset-allocation-model-for-semi-active-investors/) | févr. 2024 | +14,6 %, 19,8 % | +16,7 %, 18,8 % |
| [Tendance seulement si le chômage monte](https://allocatesmartly.com/philosophical-economics-growth-trend-timing-redux/) | janv. 2017 | +10,4 %, 33,7 % | +14,3 %, 33,7 % |
| Sortir quand la courbe du VIX s'inverse | août 2019 | +10,7 %, 30,5 % | +14,6 %, 33,7 % |
| [Le contraire : acheter à ce moment-là](https://mdpi.com/1911-8074/12/3/113) | août 2019 | +9,4 %, 33,7 % | +14,6 %, 33,7 % |
| [Secteurs près de leur plus haut d'un an](https://quantpedia.com/strategies/52-weeks-high-effect-in-stocks/) | janv. 2012 | +9,8 %, 33,3 % | +14,3 %, 33,7 % |
| [Acheter une clôture au plus bas du jour](https://quantpedia.com/buy-the-panic-skip-the-euphoria-the-internal-bar-strength-effect-thirteen-years-later-2013-2026/) (QQQ) | janv. 2014 | +6,9 %, 20,9 % | +13,1 %, 33,7 % |
| Acheter un repli sous une bande basse | juin 2024 | +6,1 %, 11,6 % | +15,0 %, 18,8 % |
| [Moyenne de 200 jours ou tournant du mois](https://www.cxoadvisory.com/calendar-effects/long-term-sma-and-totm-combination-strategy) | janv. 2022 (*) | +6,3 %, 20,5 % | +10,5 %, 24,5 % |
| [Tournant du mois](https://quantpedia.com/strategies/turn-of-the-month-in-equity-indexes/) | avril 2008 | −1,0 %, 28,4 % | +11,5 %, 51,5 % |
| [Obligations longues en fin de mois](https://allocatesmartly.com/predictable-end-of-month-treasury-etf-returns/) | janv. 2020 | +1,1 %, 13,4 % | +14,0 %, 33,7 % |
| [Économie, taux et tendance réunis](https://quantpedia.com/avoid-equity-bear-markets-with-a-market-timing-strategy-part-3/) | avril 2023 | −1,0 %, 11,6 % | +18,4 %, 18,8 % |
| **Crypto, contre le bot** | | | |
| [Les 3 grandes cryptos les plus calmes](https://doi.org/10.1016/j.frl.2021.102422) | oct. 2021 | +6,4 %, 21,4 % | +6,5 %, 29,4 % |
| [Quantité de stablecoins](https://bitcoinmagazine.com/markets/why-liquidity-matters-for-bitcoin) | janv. 2022 (*) | +6,2 %, 55,9 % | +7,1 %, 21,9 % |
| [Acheter la peur, vendre l'avidité](https://bitcoinmagazine.com/markets/how-a-bitcoin-fear-and-greed-index-trading-strategy-beats-buy-and-hold-investing) | nov. 2023 | +11,6 %, 65,4 % | +17,4 %, 19,3 % |
| [Incertitude économique](https://doi.org/10.1080/1351847X.2020.1835685) | déc. 2020 | +14,1 %, 76,6 % | +18,2 %, 33,9 % |
| [Tournant du mois sur le bitcoin](https://doi.org/10.1108/MF-02-2022-0084) | avril 2022 | −26,5 %, 76,7 % | +10,6 %, 21,9 % |
| [Bitcoin en fin de mois](https://valuelytica.substack.com/p/end-of-month-effect-in-bitcoin) | janv. 2022 (*) | −22,5 %, 76,2 % | +7,1 %, 21,9 % |

(*) Date de publication inconnue : jugée depuis 2022.

* **Ce que certaines apportent quand même : du calme.** Les trois premières règles de bourse ont eu des
  baisses moins fortes, mais moins de gain. Même rapporté au risque, l'avantage n'est pas prouvé : la meilleure
  a 7 % de chances d'être un hasard, et sur 29 essais, il est normal d'en trouver une ou deux comme ça.
* **La plus tentante a échoué à l'examen.** [Acheter les 2 secteurs qui ont le mieux fait onze mois plus
  tôt](https://quantpedia.com/front-running-seasonality-in-us-stock-sectors/) (décembre 2024) : +33 % par an en 2025 et 2026, contre +13 % pour
  le S&P 500. Même règle sur trois marchés que l'auteur n'avait pas regardés : États-Unis 1987-1999 (Sharpe de
  1,01 contre 1,22 pour les mêmes fonds gardés), Canada depuis 2003 (0,61 contre 0,70), Europe depuis 2009
  (0,41 contre 0,66). Trois échecs sur trois : pas d'essai en argent fictif.
* **Trop récentes pour être jugées** : fin de mois entre actions et obligations, « Defense First », or et
  obligations, la rotation de secteurs ci-dessus, loi de puissance du bitcoin, humeur lente du marché, stock
  d'USDT, bitcoin ou or, et la grille.
* **Les robots « grille »** (Pionex, 3Commas, Bitsgap) : une version simple rejouée sur le bitcoin, trois
  réglages. Depuis 2022, −5 à −10 % par an aux frais de Kraken, contre −1 % en gardant et +7 % pour le bot. De
  2018 à 2021, +14 à +34 %, contre +77 % en gardant et +54 % pour le bot. Une étude démontre que le
  [gain espéré d'une grille classique est nul](https://arxiv.org/abs/2506.11921) avant les frais.
* **Les IA qui tradent** : dans [91 essais de 6 IA](https://arxiv.org/abs/2611.19530), aucun talent mesurable, et autant de
  gain sans lire les nouvelles. C'est la question que pose notre propre match (`essai-papier/MATCH.md`). Une
  [étude plus favorable](https://arxiv.org/abs/2601.11958) existe, sur neuf mois et avec un achat-revente chaque jour.
* **Limites.** Beaucoup de pages n'ont été lues qu'en extraits. Plusieurs règles sont notre traduction d'une étude
  qui mesurait un effet sans donner de règle (VIX, stablecoins, incertitude, volatilité). Le chômage est utilisé
  dans sa version révisée. Quatre règles ont été recodées une deuxième fois, autrement : mêmes chiffres.

## Installation

Pour faire tourner le bot en papier sur une machine toujours allumée, suivez
[DEMARRAGE.md](DEMARRAGE.md) : `bash deploy/installer.sh` (Linux, Raspberry
Pi OS, macOS) ou `powershell -ExecutionPolicy Bypass -File
deploy\installer.ps1` (Windows) vérifie Python, installe les bibliothèques
dans `.venv`, crée `config.yaml` en papier, vérifie la connexion à Kraken,
puis programme un passage toutes les 15 minutes si vous le confirmez.

Installation à la main, pour le développement et les études (Python 3.10 ou
plus récent). Sous Windows, `.venv\Scripts\activate` à la place de la ligne
`source` :

```bash
cd trading-bot
python -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
python -m pytest
```

La dernière commande lance les 665 tests, sans accès réseau (quelques-uns
demandent shellcheck, pwsh, dash ou root).

## Utilisation

### 1. Télécharger l'historique

```bash
python -m tradebot download --symbol BTCUSDT --timeframe 1d --start 2017-08 --out data/BTCUSDT-1d.csv
python -m tradebot download --symbol ETHUSDT --timeframe 1d --start 2017-08 --out data/ETHUSDT-1d.csv
```

Source par défaut : les archives gratuites de Binance (aucun compte
nécessaire, seulement des fichiers publics). Avec `--source ccxt --exchange
kraken --symbol BTC/USD`, les bougies viennent directement d'une plateforme ;
Kraken n'en renvoie que les 720 dernières.

Seules les bougies clôturées sont enregistrées. Les premiers jours du mois,
le mois précédent est repris des fichiers quotidiens de Binance (l'archive
mensuelle n'est publiée qu'au bout de quelques jours). `download` signale
les bougies manquantes. Au milieu de la série : pour la crypto, toute bougie
manquante ; pour les ETF et le forex, plus de deux jours ouvrés d'affilée sans
séance. À la fin : pour la crypto, toute bougie clôturée manquante ; pour les
ETF et le forex, plus de 5 jours ouvrés sans données après la dernière séance
(la série forex de la Réserve fédérale ne paraît qu'une fois par semaine).
`--start` et `--end` (mois AAAA-MM) valent pour toutes les sources ; sans
`--start`, binance, ccxt et yahoo partent de janvier 2005, alors que
`--source etf` et `--source fx` gardent tout l'historique (le labo s'en sert
pour le forex). Quand une crypto
n'a aucune bougie pendant au moins 7 jours (retrait de la cote, ou symbole
repris par un autre actif, comme LUNAUSDT en mai 2022), seule la dernière
période de cotation est gardée ; `--all-listings` garde tout l'historique.

### 2. Backtester

```bash
python -m tradebot backtest --data data/BTCUSDT-1d.csv --config config.example.yaml --report reports/btc.html
python -m tradebot backtest --data data/BTCUSDT-1d.csv --strategy trend --fee 0.008
python -m tradebot backtest --data data/BTCUSDT-1d.csv --param entry=40 --param exit=30 --start 2022-01-01
```

### 3. Vérifier la robustesse

Sensibilité aux réglages : un plateau de bons résultats est rassurant, un pic
isolé ne l'est pas.

```bash
python -m tradebot sweep --data data/BTCUSDT-1d.csv --strategy donchian \
    --grid entry=20,40,55,80,100,150 --grid exit=10,20,30,40,60
```

Walk-forward : apprentissage sur 3 ans, test sur l'année suivante, puis
décalage.

```bash
python -m tradebot walkforward --data data/BTCUSDT-1d.csv --strategy donchian \
    --grid entry=20,40,55,80,100,150 --grid exit=10,20,30,40,60
```

### 4. Le labo virtuel

Les données d'abord (la crypto est déjà téléchargée ci-dessus) :

```bash
for s in SPY QQQ IWM TLT GLD; do
  python -m tradebot download --source yahoo --symbol $s --out data/$s-1d.csv
done
for p in EURUSD GBPUSD USDJPY AUDUSD USDCAD USDCHF; do
  python -m tradebot download --source fx --symbol $p --out data/$p-1d.csv
done
```

Puis le tournoi, le portefeuille et la simulation, dans `reports/labo.html`
(`--no-simulate` : sans la simulation, en quelques secondes) :

```bash
python -m tradebot lab
```

Le vrai bot sur la plateforme virtuelle, pour un marché et une stratégie au
choix :

```bash
python -m tradebot simulate --data data/QQQ-1d.csv --strategy tsmom --param target_vol=0.15 \
    --costs etf --symbol QQQ/USD --from 2019-01-01
```

Sans accès à Yahoo, `--source etf` utilise deux copies publiques de ses
données hébergées sur GitHub, recousues et vérifiées l'une contre l'autre ;
TLT et GLD s'y arrêtent fin 2025 (le téléchargement le signale) :
rafraîchissez-les avec `--source yahoo` avant de vous fier aux résultats.
`--costs crypto|etf|forex` choisit le
modèle de coûts d'une classe d'actifs pour `backtest`, `sweep`,
`walkforward` et `simulate`. `--capital` (sinon le capital de `--config`,
sinon 10 000) vaut pour les mêmes commandes : avec un plafond d'ordre
(`max_order_value`), le résultat dépend de la taille du compte. Les stratégies vendeuses (`allow_short: true`)
ne servent qu'au labo : le bot papier ou réel les refuse.

### 5. Trading papier (à faire pendant au moins un à deux mois)

Installation et programmation automatiques : voir
[DEMARRAGE.md](DEMARRAGE.md). À la main :

```bash
cp config.example.yaml config.yaml
python -m tradebot check --config config.yaml
python -m tradebot run --config config.yaml
python -m tradebot status --config config.yaml
```

Ajustez d'abord symbole, capital et frais dans `config.yaml`. Sans `--once`,
`run` tourne en boucle : un cycle après chaque clôture.

Le mode papier lit les vrais prix de la plateforme, sans clé API, et simule les
ordres. Le journal des ordres est dans `state/trades.csv`, la courbe de
capital dans `state/equity.csv`, l'historique dans `state/bot.log`.

Plutôt qu'une boucle permanente, le plus robuste est de lancer un passage
toutes les 15 minutes (`run --once`) avec le planificateur de la machine :
voir « Faire tourner le bot tout seul ». Un passage sur une bougie déjà
traitée ne fait rien : un double lancement est sans danger. Deux instances ne
peuvent pas tourner en même temps (verrou). Une erreur qui dure, y compris au
démarrage (clés, confirmation du mode réel, plateforme, paire), est écrite
dans `bot.log` et signalée une seule fois, puis « Cycle rétabli » ; elle
n'est signalée à nouveau que si son texte change. Un fichier de réglages
illisible (une faute de frappe) arrête le bot avant l'ouverture du journal :
avec `--once`, l'alerte part quand même sur Telegram si `.env` contient ses
identifiants. Après toute modification, lancez `check`. `run --once` renvoie 0, 2
en cas d'erreur pendant le cycle, 1 si le bot ne peut pas démarrer.

#### Le résumé quotidien (Telegram, facultatif)

Créez un bot avec @BotFather, mettez `TELEGRAM_BOT_TOKEN` et
`TELEGRAM_CHAT_ID` dans `.env`, puis `notify.telegram: true` (pas à pas dans
[DEMARRAGE.md](DEMARRAGE.md)). Avec `notify.heartbeat: true`, réglé ainsi
dans les fichiers d'exemple, le bot envoie un résumé à chaque nouvelle
bougie : un par jour avec des bougies journalières, juste après minuit UTC.
Chaque ordre ou stop exécuté envoie aussi une courte alerte (« Achat… »,
« Vente… ») : c'est le même ordre, repris en tête du résumé. Exemple de
résumé (papier, données réelles) :

```
[paper] Portefeuille de 2 bots — clôture du 02/01/2024
ACHAT BTC/USD : 0,01102492 BTC à 44 991,87 USD (496,03 USD) — entrée : cassure du canal
Total : 995,54 USD, −4,46 USD (−0,4 %) depuis le départ (1 000,00 USD)
• BTC/USD : 44 946,91 USD ; 0,01102492 BTC = 495,54 USD (100 %)
  Stop 40 542,93 USD (−9,8 %, simulé en papier) ; capital 495,54 USD (−0,9 %), recul −0,9 %
  Sortie si le prix passe sous le stop 40 542,93 USD (−9,8 %)
• ETH/USD : 2 355,34 USD ; hors marché
  Capital 500,00 USD (+0,0 %)
  Achat si une clôture dépasse 2 445,80 USD (+3,8 %)
```

* **Le niveau annoncé est celui qu'utilisera la prochaine clôture**, calculé
  avec les seules données déjà connues (vérifié stratégie par stratégie).
  C'est un seuil, pas le prix payé : l'ordre d'achat part au marché après la
  clôture, donc un peu ou nettement plus haut. Pour les stratégies revues
  chaque mois, c'est la date de la revue et sa condition.
* Les ajustements de taille (quand la volatilité change) ne sont pas annoncés
  à l'avance : ils apparaissent comme « ajustement de la taille de la
  position ».
* Un ordre ou un stop exécuté passe en tête. Quand Kraken exécute le stop
  pendant la journée, le message part au passage suivant (15 minutes au
  plus) ; le prochain signal revient à la clôture.
* Le stop est « posé chez la plateforme » (il protège même machine éteinte)
  ou « vérifié par le bot » à chaque clôture. Bot arrêté sans stop chez la
  plateforme : « NON exécuté », il prévient mais ne vend pas.
* Avec `heartbeat: false`, le résumé ne part qu'après un ordre ou un stop, ou
  à chaque bougie quand le bot est arrêté. Avec des bougies de 4 h ou de 1 h,
  préférez ce réglage : sinon 6 ou 24 messages par jour.
* Un portefeuille envoie un seul résumé pour tous ses bots ; les alertes
  (ordre, arrêt, erreur) partent en plus, bot par bot. Au-delà d'une
  quinzaine de bots, ceux qui n'ont rien à signaler tiennent en une ligne.
* Si une notification échoue (jeton ou identifiant faux, panne réseau), le
  journal (`bot.log`, ou `portefeuille.log` pour un portefeuille) le signale,
  sans jamais écrire le jeton.

### 6. Passage en réel

1. Vérifiez que la plateforme est autorisée là où vous résidez (par exemple,
   au Canada, le registre des ACVM ; en France, celui de l'AMF). Relevez aussi
   la grille de frais de **votre** compte et reportez-la dans
   `costs.fee_rate` (voir « Choisir une plateforme »).
2. Créez une clé API réservée au bot. Chez Kraken, cochez seulement
   *Query Funds*, *Query Open Orders & Trades*, *Query Closed Orders & Trades*,
   *Create & Modify Orders* et *Cancel/Close Orders* ; **jamais** *Withdraw
   Funds*. Le bot a besoin de lire ses ordres ouverts et passés pour retrouver
   un ordre dont la réponse s'est perdue : `check` (et `portfolio check`)
   vérifie ces droits. Si
   possible, limitez la clé à l'adresse IP de la machine et donnez-lui une
   date d'expiration. Une clé par bot ou par portefeuille, jamais partagée
   avec un autre logiciel.
3. Mettez les clés dans `.env` (voir `.env.example`), jamais dans `config.yaml`
   ni dans git. Le bot lit le `.env` du dossier de `config.yaml`, puis celui
   du dossier courant, sans écraser une variable déjà définie. Enregistrez-le
   en UTF-8 : une ligne illisible est ignorée et signalée par son numéro,
   jamais par son contenu.
4. **Retirez d'abord le passage papier programmé** (`bash deploy/installer.sh
   --desinstaller` ; Windows : `powershell -ExecutionPolicy Bypass -File
   deploy\installer.ps1 -Desinstaller` ; systemd, installé à la main :
   `systemctl --user disable --now tradebot.timer` ; launchd : `launchctl
   unload ~/Library/LaunchAgents/com.tradebot.plist`) : il relit
   `config.yaml` toutes les 15 minutes, et passerait de vrais ordres avant
   vos vérifications si `TRADEBOT_CONFIRM_LIVE=oui` est déjà dans `.env`.
   Puis, dans `config.yaml` : `mode: live`, un `capital` modeste, et
   `state_dir: state-live` (le bot refuse de mélanger l'état papier et l'état
   réel).
5. Lancez `python -m tradebot check --config config.yaml`.
6. Lancez avec `TRADEBOT_CONFIRM_LIVE=oui python -m tradebot run --config config.yaml --once`,
   puis programmez ce passage toutes les 15 minutes (lignes réelles de
   `deploy/cron.txt`). Sans cette variable, le mode réel refuse de démarrer.
   PowerShell : `$env:TRADEBOT_CONFIRM_LIVE = "oui"` d'abord, puis la commande
   sans ce préfixe ; pour la tâche planifiée, voir l'en-tête de
   `deploy\windows-tache.ps1`.
7. Au premier achat, qui peut se faire attendre des semaines, vérifiez sur le
   site de la plateforme que l'ordre et le stop apparaissent comme prévu (un
   ordre « stop-loss » ouvert chez Kraken). D'ici là, `status` doit montrer
   « Mode live » et, chaque jour, la bougie de la veille.

Portefeuille : mêmes étapes dans `portefeuille.yaml` (`mode: live`, un autre
`state_dir`, par exemple `state-live`), avec `portfolio check` et `portfolio
run --config portefeuille.yaml --once`.

### 7. Plusieurs cryptos : le portefeuille de bots

```bash
cp portefeuille.recommande.yaml portefeuille.yaml
python -m tradebot portfolio check  --config portefeuille.yaml
python -m tradebot portfolio run    --config portefeuille.yaml --once
python -m tradebot portfolio status --config portefeuille.yaml
python -m tradebot portfolio report --config portefeuille.yaml
python -m tradebot portfolio reset-halt --config portefeuille.yaml --symbol BTC/USD
```

`portefeuille.example.yaml` est un autre modèle, à adapter. `report` écrit les
courbes dans `reports/portefeuille.html` ; `reset-halt` relance un bot arrêté.
Après toute modification du fichier, lancez `portfolio check` : une faute de
frappe arrête tous les bots.

Chaque bot du portefeuille est le bot habituel : sa crypto, sa part du
capital, son stop, son journal, dans son propre sous-dossier. Les bots
passent l'un après l'autre sur **une seule connexion** (Kraken refuse les
requêtes simultanées d'une même clé). La panne d'un bot n'arrête pas les
autres, même celle d'une paire retirée ou renommée par la plateforme ; elle
est signalée une fois, puis son rétablissement. Règles : une crypto = un bot,
même devise de cotation pour tous. Le ménage des ordres oubliés d'un bot ne
touche jamais au stop d'un autre.

En réel, les bots déjà lancés passent d'abord : leurs stops exécutés et leurs
ordres retrouvés sont enregistrés. Puis chaque nouveau bot, dans l'ordre du
fichier, ne démarre que si sa part entière est libre sur le compte, en plus
des liquidités des bots lancés, et si aucun bot lancé n'a d'ordre en suspens
(ni d'erreur alors qu'il détient une position ou un stop). Sinon il reste
« non lancé » : la raison est signalée une fois et affichée par `portfolio
status`, et les autres bots continuent. Il démarre au premier passage où sa
part est là. La part d'un bot est lue à son premier lancement : la modifier
ensuite n'a aucun effet (`status` et `check` le signalent).

Une erreur qui empêche tout le passage (passage précédent pas encore fini,
clés manquantes, plateforme injoignable, `TRADEBOT_CONFIRM_LIVE` absent) est
écrite dans `portefeuille.log` et signalée une seule fois, pas tous les
quarts d'heure, puis « Passage rétabli ». `portfolio run --once` renvoie 0
si tout a tourné, 2 si un bot est en erreur ou « non lancé » (ou si le
passage a échoué), 1 s'il ne peut pas démarrer. `portfolio check` fait les
mêmes vérifications que `check` (paires, historique, droits de la clé, état
déjà enregistré) ; en réel, il demande d'abord un passage si un stop s'est
exécuté ou si un ordre est en suspens depuis le dernier, car ces liquidités
ne sont pas encore dans le grand livre du bot.

`portefeuille.recommande.yaml` vient de l'étude « Combien de cryptos ? » :
deux bots en papier, à parts égales (2 × 500 USD ; au minimum 40 USD par
bot), sur BTC/USD et ETH/USD, les deux cryptos les plus échangées en novembre
2026. Pour en essayer une 3e, retirez le `#` devant la ligne SOL/USD : dans
les tests, elle n'a pas aidé nettement, et son bot déclenche souvent le
coupe-circuit (`portfolio reset-halt --symbol SOL/USD` le relance).
`portfolio check` confirme que chaque paire existe chez Kraken ; certaines ne
sont pas offertes partout, prenez alors la suivante du classement. Revoyez la liste chaque 1er janvier avec `python -m tradebot
universe --rank 2027-01-01`, en écartant ce qui n'est pas une crypto à suivre
(actions ou or « tokenisés », stablecoins récents). Ne remplacez un bot que
lorsqu'il est sorti du marché (quantité nulle et aucun stop dans `portfolio
status`), et donnez au nouveau ce qui reste à l'ancien.

### 8. Le test sans biais du survivant

```bash
python -m tradebot universe --download
python -m tradebot universe
python -m tradebot universe --rank 2027-01-01
```

`--download` sert la première fois (archive publique de Binance). Sans option :
le calcul et le tableau de bord, dans `reports/univers.html`.
`--rank` donne seulement le classement d'un départ à venir (mêmes règles,
aucun calcul). Il refuse un mois que Binance n'a pas encore publié :
réessayez quelques jours plus tard. `basket_sizes` et `inverse_vol_days`,
dans `univers.yaml`, règlent la section « Combien de cryptos ? » ; sans
`basket_sizes`, elle n'apparaît pas.

Règles dans `univers.yaml` ; résultats dans « Au-delà du bitcoin ». Après
un changement de règles (`size`, `quote`, `exclude`), relancez avec
`--download` : `univers.json` garde les règles de chaque départ, et le calcul
refuse une sélection faite avec d'autres règles.

## Sécurité en mode réel

* **Grand livre propre au bot** : il ne gère que `capital` (lu à son premier
  lancement) et ce qu'il a lui-même acheté. Le reste du compte n'est jamais touché, et il ne vend
  jamais plus que ce qu'il possède.
* **Stop permanent chez la plateforme** (Kraken) : posé dès l'achat, remonté
  chaque jour en modifiant l'ordre existant (si la plateforme refuse la
  modification, le stop est annulé puis reposé aussitôt), et laissé en place
  entre deux passages. La position reste protégée si la machine s'éteint,
  plante ou perd le réseau. Le stop n'est retiré qu'au
  moment d'une vente voulue, et reposé si cette vente échoue. Sur les
  plateformes non testées (réglage `exchange_stops: auto | on | off`), le
  stop est vérifié par le bot à chaque clôture de bougie, avec une vente au
  marché : rien ne protège alors la position entre deux clôtures, ni quand
  la machine est éteinte.
* **Jamais d'ordre en double** : chaque ordre porte un identifiant client
  (« tb… ») enregistré **avant** l'envoi. Si la réponse se perd (coupure,
  plantage, maintenance), le passage suivant retrouve l'ordre par cet
  identifiant au lieu de le renvoyer ; tant qu'il est en suspens, aucun autre
  ordre ne part. Un refus explicite de la plateforme est sûr : l'ordre
  n'existe pas, il n'est pas compté.
* **Rapprochement avec le compte** : moins d'actif que prévu (vente manuelle,
  retrait) ou plus que prévu (ordre exécuté sans être enregistré) : le bot
  s'arrête ; son stop chez la plateforme reste posé tant que vous ne
  l'annulez pas.
* **Coupe-circuit** : à −45 % depuis le sommet (pire perte historique du
  backtest : 39 %), il vend tout et s'arrête.
* **Bot arrêté** : il ne passe plus d'ordre au marché, garde son stop et
  continue d'alerter : l'arrêt est signalé une fois, puis un résumé à chaque
  nouvelle bougie, et rien entre deux bougies. Pour reprendre, après
  vérification : `python -m tradebot reset-halt --config config.yaml` (refusé
  pendant un passage : réessayez juste après). Options :
  `--clear-pending` (ordre en suspens vérifié à la main sur la plateforme),
  `--rebase` (vous avez vous-même ajouté de la crypto au compte ; après un
  retrait ou une vente de la crypto du bot, corrigez plutôt `qty` dans
  `state.json`, comme l'indique le message d'arrêt : `--rebase` refuse alors
  de lever l'arrêt ; si le stop du bot s'est exécuté depuis le dernier
  passage, il demande d'abord un passage, qui l'enregistre),
  `--reset-peak` (repartir du capital actuel pour le coupe-circuit, automatique
  si le coupe-circuit a tout vendu).
* **Données périmées** : pas d'ordre si la dernière bougie a plus de deux
  jours de retard, même quand le flux de la plateforme se fige.
* **Bougies manquées** pendant une panne : rejouées pour la mémoire de la
  stratégie (changement de mois, plus haut atteint), sans ordre rétroactif.
* **Plafond d'ordre** optionnel (`max_order_value`), contre un bug qui
  voudrait acheter cent fois trop. Le bot entre alors en plusieurs fois, sur
  plusieurs bougies ; le backtest fait de même (avec `--config`, il prend
  aussi le capital du bot).
* **Journal complet** des ordres dans `trades.csv` (voir « Impôts »).

## Faire tourner le bot tout seul

Le plus simple et le plus robuste : **un passage toutes les 15 minutes**
(`run --once`, ou `portfolio run --once`) lancé par le planificateur de la
machine. Un passage ne fait rien tant qu'aucune nouvelle bougie n'est close.
Après une coupure (veille, réseau, maintenance de la plateforme), le bot
rattrape au plus tard 15 minutes après le retour ; entre-temps, le stop posé
chez Kraken protège la position. Les heures des bougies sont en UTC : le
fuseau de la machine et les changements d'heure n'ont aucun effet.

Modèles prêts à l'emploi dans `deploy/` (remplacez `/chemin/vers/trading-bot`) :

| Machine | Fichier | Particularité |
|---|---|---|
| Linux, Raspberry Pi | `tradebot.service` + `tradebot.timer` (systemd) | un passage manqué machine éteinte part au redémarrage (`Persistent=true`) |
| Linux, macOS | `cron.txt` | le plus simple |
| macOS | `com.tradebot.plist` (launchd) | passage au réveil si la machine dormait |
| Windows | `windows-tache.ps1` (Planificateur de tâches ; `-Portefeuille`, `-Retirer`) | rattrapage après la veille, aussi sur batterie |

`bash deploy/installer.sh` (ou `deploy\installer.ps1` sous Windows) installe
tout puis, après confirmation, ajoute la ligne de `cron.txt` à la crontab (ou
crée la tâche de `windows-tache.ps1`). Cette ligne finit par
`# tradebot-installer` : relancer le script ne la double jamais,
`--desinstaller` ne retire qu'elle, et les autres lignes de la crontab
restent intactes. Une seule ligne à la fois : `--portefeuille` (copie de
`portefeuille.recommande.yaml`) remplace celle du bot seul, et inversement.
Le script refuse une configuration en mode réel, un lancement avec sudo, une
vérification (`check`) en échec et, sous macOS, un projet rangé dans
Documents, Bureau, Téléchargements ou iCloud Drive (macOS en interdit l'accès
aux tâches planifiées). Sous macOS, il affiche aussi les commandes launchd
avec le vrai chemin, sans les exécuter. Sous Windows, la tâche tourne tant
que la session est ouverte (écran verrouillé compris). Les versions Windows
et macOS n'ont pas pu être essayées sur de vraies machines.

Les lignes de `cron.txt` créent le dossier de leur journal (`mkdir -p`) :
sans lui, le shell refuserait la redirection `>>` et le bot ne tournerait
jamais, sans la moindre alerte. Pour launchd, créez ce dossier avant de
charger le fichier (voir son en-tête).

Conseils :

* une machine allumée en permanence (mini-PC, Raspberry Pi 5, qui a une
  horloge intégrée, petit serveur) vaut mieux qu'un portable qui dort ;
* évitez les tâches planifiées de GitHub Actions : elles peuvent être
  retardées ou sautées aux heures chargées, et l'état du bot doit être
  conservé d'un passage à l'autre sur la même machine ;
* `.env` lisible par vous seul (`chmod 600 .env`), et sauvegardez le dossier
  d'état (`state-live/`) ailleurs que sur la machine ;
* pour savoir si la machine elle-même s'est arrêtée, un service de
  surveillance « par ping » peut recevoir un signal à chaque passage réussi
  (par exemple, ajoutez `&& curl -fsS -m 10 https://hc-ping.com/VOTRE-ID` à la
  ligne cron, avant `# tradebot-installer` si l'installateur l'a écrite, et
  remettez-le si vous relancez l'installateur) et vous prévenir quand les
  signaux cessent.

## Choisir une plateforme

Le bot passe par ccxt, mais une plateforme ne convient vraiment que si son
**stop au marché** fonctionne avec lui. Vérifié dans le code de ccxt 4.5.98
(décembre 2026) :

| Plateforme | Stop posé chez la plateforme | Remarques |
|---|---|---|
| **Kraken** | **oui** : ordre « stop-loss » natif, déplacé sur place (remplacé si la modification est refusée) | parcours complet testé sur une plateforme simulée ; lecture des prix vérifiée sur la vraie API, ordres réels jamais essayés. Au Canada, Payward Canada (Kraken) est inscrite comme courtier restreint auprès des ACVM, Québec compris : vérifiez sur leur registre. Sa décision d'origine, du 1er avril 2025, vaut deux ans, donc jusque vers le 1er avril 2027 ; elle a été modifiée le 18 août 2026, et la nouvelle date de fin n'a pas pu être lue |
| NDAX (Canada) | non avec le bot actuel (ccxt attend un autre paramètre) : stop vérifié à chaque bougie | frais fixes de 0,20 %, mais environ 0,42 % par ordre avec l'écart de prix (voir la mesure plus bas). Jamais essayé avec le bot, dont la configuration ne lit pas encore l'identifiant de compte exigé par NDAX. Son contrat demande, pour l'accès par API, une formation, un questionnaire réussi et une attestation chaque année. NDAX est courtier en placement depuis le 19 décembre 2024. Une partie de ses dispenses s'arrêtait au 19 décembre 2026 ; l'autorité de l'Ontario liste une décision modifiée le 18 août 2026, dont le texte n'a pas pu être lu (sa nouvelle date de fin est donc inconnue) : à vérifier auprès de l'AMF avant tout dépôt |
| Coinbase Advanced | non : seulement des stops à cours limité, qui peuvent ne pas s'exécuter si le cours saute ; stop vérifié à chaque bougie | ordres au marché pris en charge |
| Autres plateformes ccxt | non testé : stop vérifié à chaque bougie | `exchange_stops: on` force le stop chez la plateforme, à vos risques |

**Frais Kraken** depuis le 9 juillet 2026, au premier niveau : 0,40 % pour un
ordre qui attend dans le carnet, **0,80 % pour un ordre au marché** (celui du
bot) ; 0,30 % et 0,60 % à partir d'environ 2 500 $ échangés en 30 jours. Le
niveau dépend aussi des avoirs déposés : 0,38 % au marché dès 20 000 $ US gardés sur
la plateforme ou 10 000 $ US échangés en 30 jours. Laisser autant d'argent à un bot
non prouvé, sur une plateforme que le FCPI ne couvre pas, n'est pas une bonne raison
de payer moins de frais. Les backtests de ce dépôt comptent
0,80 % plus 0,05 % de glissement pour la crypto.

**Les abonnements « zéro frais » ne servent pas au bot.** D'après leurs pages d'aide (extraits lus par un
moteur de recherche le 23 décembre 2026), Kraken+ (4,99 $ par mois, jusqu'à 10 000 $ d'échanges par mois) et
Coinbase One excluent les ordres passés sur Kraken Pro, par l'API ou sur Coinbase Advanced, donc ceux d'un robot. Pour
quelqu'un qui achète à la main, un écart de prix non annoncé s'ajoute. Même sans cet écart, Kraken+
ne coûte moins cher que Kraken Pro qu'à partir d'environ 625 $ d'achats par mois au marché, ou 1 250 $ avec
un ordre qui attend dans le carnet.

**NDAX mesuré sur ses propres données** (carnet lu 21 fois en dix minutes le
22 décembre 2026, et cours à la minute du 27 octobre au 22 décembre) :

| | Bitcoin | Ether |
|---|---:|---:|
| Demi-écart de prix NDAX, ordre de 500 à 5 000 $ CA | 0,22 % | 0,21 % |
| Le même chez Kraken, paire en $ CA | 0,06 % | 0,08 % |
| Coût d'un ordre NDAX, frais de 0,20 % compris | 0,42 % | 0,41 % |
| Demi-écart NDAX à minuit UTC, heure du bot | 0,25 % | 0,21 % |

Pendant une chute de plus de 8 % en deux heures, acheter de l'ether chez NDAX coûtait
0,9 % de plus que le prix mondial, avant les frais (20 minutes avec échange, presque
toutes les 4 et 5 décembre 2026 : c'est très peu). Et le 10 octobre 2025, le plus bas
du bitcoin chez NDAX est resté 4 % au-dessus du plus bas mondial : on n'y achète pas
vraiment le creux. NDAX ne garde les cours à la minute que quelques semaines, donc les
krachs plus anciens ne peuvent pas être mesurés aussi finement.

**Devise** : au Canada, les plateformes inscrites ne proposent pas l'USDT ;
tradez en CAD, USD ou USDC (`BTC/CAD`...). Trader dans sa devise simplifie
aussi les impôts.

## Impôts : ce que le journal garde

Ce n'est pas un conseil fiscal : renseignez-vous auprès d'un professionnel.

`trades.csv` garde une ligne par exécution : date et heure (UTC), bougie,
achat ou vente, quantité, prix, montant, frais et leur devise d'origine,
identifiants d'ordre (plateforme et client), raison (signal, stop,
coupe-circuit) et capital après l'ordre. `equity.csv` garde la valeur du
capital à chaque bougie. Téléchargez aussi chaque année les relevés de la
plateforme : ce sont les documents d'origine.

Au Canada (ARC, Revenu Québec), chaque vente ou échange de crypto est en
principe une disposition à déclarer, en dollars canadiens, avec un coût moyen
des unités détenues frais compris ; les registres se gardent au moins six ans.
Trois points concernent particulièrement un bot :

* trader en USD oblige à convertir chaque opération au taux du jour de la
  Banque du Canada : trader en CAD l'évite ;
* une sortie par stop suivie d'un rachat dans les 30 jours peut tomber sous la
  règle de la « perte apparente » (perte refusée, reportée sur le coût des
  nouvelles unités) ;
* la fréquence des opérations compte pour décider s'il s'agit de gains en
  capital ou d'un revenu d'entreprise ; un bot journalier qui fait quelques
  allers-retours par an penche plutôt vers le premier cas, mais c'est une
  appréciation au cas par cas.

En France, les règles diffèrent : l'imposition porte en principe sur les
conversions en euros, pas sur les échanges entre cryptos.

## Structure

```
tradebot/
  data.py          bougies : archives Binance, plateformes ccxt, CSV
  sources.py       ETF (Yahoo ou copies GitHub) et forex (Réserve fédérale)
  indicators.py    EMA, ATR, RSI, volatilité, canaux (tous causaux)
  strategies/      donchian (défaut), tsmom, sma_filter, rsi2, trend, buy_hold
  backtest.py      moteur bougie par bougie : frais, glissement, stops,
                   ventes à découvert et portage (labo)
  metrics.py       Sharpe, perte maximale, allers-retours…
  walkforward.py   sensibilité et validation walk-forward
  config.py        lecture et validation de config.yaml
  checks.py        vérifications communes à check, portfolio check et reset-halt
  risk.py          taille des ordres, seuils, coupe-circuit
  broker.py        exécution papier ou réelle (ccxt), stops, ordres retrouvés
  live.py          cycle de trading
  portfolio.py     portefeuille de bots sur un même compte
  portfolio_report.py   tableau de bord HTML du portefeuille
  state.py         état persistant, journal, courbe de capital, verrou
  notify.py        notifications : journal local et Telegram
  summary.py       résumé quotidien pour le téléphone
  formats.py       nombres, dates et pourcentages à la française
  timeframes.py    durées des unités de bougies
  report.py        rapport HTML d'un backtest
  virtual.py       plateforme virtuelle et simulation du vrai bot
  lab.py           labo : tournoi, portefeuille de bots, références
  lab_report.py    tableau de bord HTML du labo
  match.py         match en argent fictif : IA, bot et règles simples
  fonds.py         essai en argent fictif : le bot avec des fonds en bourse
  krach.py         essai en argent fictif : acheter les krachs éclairs
  bourse.py        essai en argent fictif : fonds gardés, et fonds avec un frein
  suivi.py         page de suivi des essais, pour téléphone (reports/suivi.html)
  universe.py      test sans biais du survivant (univers crypto par année)
  universe_report.py    tableau de bord HTML de ce test
  cli.py           ligne de commande
lab.yaml           définition du labo (bots, candidates, coûts, règles)
univers.yaml       définition du test sans biais du survivant
config.example.yaml, portefeuille.example.yaml   modèles de configuration
portefeuille.recommande.yaml   portefeuille de l'étude « Combien de cryptos ? » (papier)
essai-papier/      essai en argent fictif, un passage par jour dans le cloud
                   (passage.sh), avec son état enregistré dans git, le
                   match contre une IA qui lit les nouvelles (MATCH.md) et
                   les essais des fonds en bourse (FONDS.md), des krachs
                   éclairs (KRACH.md) et de la bourse (BOURSE.md) ;
                   idees.csv : toutes les idées testées et leur verdict
                   limites.csv : ce qui est normal pour le bot sur 1 mois à 1 an
                   (recalculé par : python -m tradebot.suivi --limites data)
DEMARRAGE.md       démarrer en papier en 15 minutes (guide court)
deploy/            installateurs (installer.sh, installer.ps1) et lancement
                   automatique : cron, systemd, launchd, Windows
tests/             665 tests (pytest), dont la plateforme virtuelle
```

Ajouter une stratégie : créer une classe héritant de `Strategy` (voir
`strategies/donchian.py`), avec un `name`, ses réglages dans `defaults`, la
propriété `warmup` (bougies nécessaires avant la première décision),
`prepare()` pour les indicateurs, `decide()` pour la décision à chaque
clôture et, au choix, `outlook()` pour le « prochain signal » du résumé
quotidien, puis l'enregistrer dans `strategies/__init__.py`. Les tests de
non-anticipation (`tests/test_lookahead.py`) s'appliquent d'office, avec ses
réglages par défaut, à toute stratégie qu'on y enregistre : modifier les prix
à partir d'une bougie ne doit changer ni le capital, ni les ordres, ni les
décisions des bougies précédentes.

## Limites connues et pistes

* Contre la vraie API de Kraken, seules la lecture des prix et la commande
  `portfolio check` en papier ont été essayées (décembre 2026). Les ordres,
  les stops et les soldes n'ont été testés que contre une fausse plateforme
  qui reproduit le comportement de ccxt. D'où l'importance de `check`, du
  papier, puis de petits montants.
* Le bot réel ne trade que la crypto au comptant (via ccxt), une crypto par
  bot. Pour les actions et le forex, il faudrait un connecteur de courtier :
  c'est la suite logique, après des mois de papier. Au Canada, peu de
  courtiers ouvrent leur API aux particuliers (Interactive Brokers, par
  exemple, l'interdit pour les titres canadiens).
* Le labo ne rémunère pas les liquidités, ce qui désavantage les stratégies
  souvent hors marché, et son portage forex est forfaitaire (1 % par an).
* **Ordres à cours limité : étudiés, non retenus.** Les ordres du bot sont au
  marché (frais « taker », 0,80 % chez Kraken au premier niveau). Un ordre
  limite qui attend dans le carnet (« maker ») coûte 0,40 %. Règle fixée
  avant les mesures : garder ce type d'ordre seulement si le Sharpe gagne au
  moins 0,05 et le rendement 1 point par an, sur BTC et sur ETH. Dans le
  backtest, chaque ordre décidé à la clôture (hors stop) est placé à ce
  cours, pour une bougie, et exécuté seulement si la bougie suivante passe
  0,05 % au-delà ; les stops restent au marché.
  * Presque tout s'exécute (BTC : 40 ordres sur 40 ; ETH : 40 sur 42 ;
    univers : 99 % de 2 346 ordres), mais les sorties au stop, au tarif
    « taker », pèsent la moitié des frais : ils baissent d'environ 20 %, pas
    de moitié.
  * BTC : 32,9 % par an contre 31,3 %, Sharpe 1,09 contre 1,05. ETH : 27,2 %
    contre 26,1 %, Sharpe 0,91 contre 0,88. Sharpe médian des six paniers de
    l'univers : 0,76 contre 0,72. C'est sous le seuil.
  * Sur BTC et ETH, le gain disparaît si le cours doit dépasser l'ordre de
    0,2 % (file d'attente défavorable). En réel, il faudrait en plus gérer
    l'ordre en attente entre deux passages, les exécutions partielles et le
    partage des fonds avec le stop.
  * Le code de l'étude n'est pas dans la version courante ; il reste dans
    l'historique git, au commit `468167d` (`backtest --entry-orders limit`).
