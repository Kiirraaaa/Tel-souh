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
  ni d'effet de levier. Le stop est posé chez la plateforme, un coupe-circuit
  coupe tout en cas de perte anormale, et un ordre douteux n'est jamais
  renvoyé.
* **Toutes les plateformes de ccxt** (Kraken par défaut, Coinbase, Bitstamp,
  Binance…).
* **Un labo honnête** : stratégies choisies sur le passé, jugées sur une
  période que le choix n'a jamais vue, coûts propres à chaque classe d'actifs.

> ⚠️ **À lire avant tout.** Ce n'est pas un conseil financier. Le trading
> automatisé peut faire perdre tout ou partie du capital engagé, et les
> résultats passés ne garantissent rien. Commencez **en papier** pendant au
> moins un à deux mois, puis en réel avec une petite somme que vous pouvez
> perdre. Créez une clé API **sans droit de retrait**.

---

## Ce que dit la recherche, et les choix qui en découlent

| Constat | Choix dans le bot |
|---|---|
| En crypto, l'effet le plus robuste relevé par les études est le *momentum en série temporelle* (ce qui monte tend à continuer). Il se concentre dans les phases haussières ; vendre à découvert y perd le plus souvent. | Suivi de tendance, **long uniquement**. |
| Les frais et le glissement détruisent les stratégies qui tradent souvent. Au premier palier, Kraken facture de 0,25 % à 0,80 % par ordre selon la région et le type d'ordre. | **Bougies journalières** : environ 3 allers-retours par an. Le backtest compte 0,40 % de frais plus 0,05 % de glissement par ordre. |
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
plupart des plateformes). Ici, tout le code tient dans une quinzaine de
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
au 17 décembre 2026. Frais de 0,40 % et glissement de 0,05 % sur chaque ordre.

| | BTC Donchian | BTC achat-conservation | ETH Donchian | ETH achat-conservation |
|---|---:|---:|---:|---:|
| Rendement annualisé | **33,9 %** | 27,4 % | **28,3 %** | 18,4 % |
| Ratio de Sharpe | **1,12** | 0,70 | **0,94** | 0,63 |
| Perte maximale | **38,5 %** | 83,2 % | **35,3 %** | 94,0 % |
| Temps investi | 34 % | 100 % | 30 % | 100 % |
| Allers-retours (9 ans) | 24 | — | 25 | — |

BTC, année par année :

| | 2018 | 2019 | 2020 | 2021 | 2022 | 2023 | 2024 | 2025 | 2026* |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Donchian | −21 % | +115 % | +91 % | +61 % | −12 % | +23 % | +67 % | −8 % | −11 % |
| Achat-conservation | −73 % | +94 % | +302 % | +60 % | −64 % | +156 % | +121 % | −6 % | −49 % |

\* 2026 : jusqu'au 17 décembre.

**Validation walk-forward** (BTC, janvier 2021 à janvier 2026, cinq années de
test jamais vues) :

| | Paramètres fixes 55/20 | Paramètres ré-optimisés chaque année | Achat-conservation |
|---|---:|---:|---:|
| Rendement annualisé | 16,9 % | 6,6 % | 21,1 % |
| Ratio de Sharpe | **0,71** | 0,36 | 0,62 |
| Perte maximale | **26,6 %** | 53,8 % | 76,6 % |

### Lecture honnête de ces chiffres

* Le bot **ne bat pas l'achat-conservation pendant les fortes hausses** (2020,
  2023, 2024) : il n'est investi qu'un tiers du temps, souvent partiellement.
  Son intérêt est d'**éviter les krachs** (2018, 2022, 2026). On obtient un
  rendement voisin pour une perte maximale divisée par deux.
* **Optimiser les paramètres sur le passé dégrade les résultats** (voir le
  walk-forward). C'est la signature du sur-ajustement. Gardez des paramètres
  ronds et classiques, et ne les retouchez pas après chaque mauvaise passe.
* Les paramètres voisins (entrée 20 à 150, sortie 20 à 60) donnent tous des
  Sharpe entre 0,8 et 1,15 sur BTC. C'est un plateau, pas un pic isolé, ce qui
  est bon signe.
* Les frais comptent, mais modérément à ce rythme : le Sharpe BTC passe de
  1,17 avec 0,10 % de frais à 1,05 avec 0,80 %.
* Mi-décembre 2026, la stratégie BTC est en recul d'environ 29 % depuis son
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
| Crypto | bitcoin, ether | Binance, depuis août 2017 | 0,40 % de frais + 0,05 % de glissement |
| Actions et ETF | S&P 500 (SPY), Nasdaq 100 (QQQ), petites capitalisations (IWM), obligations américaines 20 ans (TLT), or (GLD) | Yahoo Finance, ajustés des dividendes, depuis 2005 | 0,02 % + 0,03 % |
| Forex | EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CAD, USD/CHF | Réserve fédérale (H.10), depuis 1990 | 0,005 % + 0,01 %, plus 1 % par an de portage |

**Les règles, fixées avant de lancer le moindre calcul :**

1. Chaque bot essaie les stratégies candidates de sa classe, avec leurs
   réglages publiés : canal de Donchian 55/20, momentum 12 mois, moyenne
   200 jours (Faber), RSI(2) de Connors, achat-conservation. Sur le forex,
   les stratégies sont acheteuses **et** vendeuses.
2. Il garde celle qui a le meilleur ratio de Sharpe **avant le 1er janvier
   2019**, s'il a au moins trois ans d'historique ; sinon, un choix a priori.
3. Si même la meilleure fait moins de 0,3 de Sharpe, le bot reste en
   liquidités.
4. On juge sur **2019 → décembre 2026**, une période que le choix n'a
   jamais vue.

### Résultats sur la période de test (2019 → 2026)

| Bot | Stratégie retenue | Sharpe sélection | Sharpe test | Rendement/an | Perte max | Achat-conserv. : rdt/an, perte max |
|---|---|---:|---:|---:|---:|---:|
| Bitcoin | Donchian 55/20 (a priori) | 1,25 | **1,10** | +33,0 % | 31,0 % | +36,8 %, 76,6 % |
| Ether | Donchian 55/20 (a priori) | 1,25 | **0,90** | +26,7 % | 35,3 % | +35,0 %, 79,3 % |
| S&P 500 | Moyenne 200 jours | 0,72 | 0,45 | +6,2 % | 33,7 % | +16,0 %, 33,7 % |
| Nasdaq 100 | Momentum 12 mois | 0,73 | 0,79 | +11,5 % | 19,1 % | +21,1 %, 35,1 % |
| Petites capitalisations | Moyenne 200 jours | 0,46 | 0,21 | +2,1 % | 35,9 % | +10,4 %, 41,1 % |
| Obligations 20 ans | Achat-conservation | 0,49 | −0,03 | −1,8 % | 48,4 % | (identique) |
| Or | Achat-conservation | 0,49 | **1,16** | +18,6 % | 22,0 % | (identique) |
| EUR/USD | Donchian (achat/vente) | 0,55 | −0,16 | −1,0 % | 14,8 % | — |
| USD/JPY | Donchian (achat/vente) | 0,36 | 0,14 | +0,7 % | 13,2 % | — |
| USD/CHF | Donchian (achat/vente) | 0,34 | −0,13 | −0,9 % | 17,8 % | — |
| GBP/USD, AUD/USD, USD/CAD | liquidités (Sharpe 0,04 à 0,19 avant 2019) | | | | | |

Les bots retenus forment un portefeuille revu chaque mois, comparé à deux
références :

| Pendant le test | Rendement/an | Volatilité | Sharpe | Perte max |
|---|---:|---:|---:|---:|
| Bots, parité de risque (méthode fixée à l'avance) | +4,8 % | 6,1 % | 0,80 | **11,9 %** |
| Bots, poids égaux (pour comparaison) | +10,2 % | 8,3 % | **1,21** | 15,4 % |
| S&P 500, achat-conservation | **+16,0 %** | 19,4 % | 0,87 | 33,7 % |
| 60/40 actions/obligations | +9,6 % | 13,0 % | 0,77 | 27,5 % |

### Ce qu'on en retient

* **Crypto : le suivi de tendance est la meilleure stratégie testée.** Sur
  bitcoin, Donchian garde presque tout le rendement de l'achat-conservation
  (33 % contre 37 % par an) avec une perte maximale de 31 % au lieu de 77 %.
  Réserve : ce choix a été fait a priori, mais en connaissant déjà
  l'historique ; ce n'est pas un test parfaitement aveugle.
* **Actions : dans le marché haussier de 2019-2026, rien n'a battu
  l'achat-conservation en rendement.** Les filtres de tendance réduisent les
  pertes (Nasdaq : 19 % au lieu de 35 %) mais coûtent la moitié du gain. Le
  filtre mensuel n'a pas évité le krach éclair de mars 2020 sur le S&P 500 :
  trop rapide pour une revue mensuelle.
* **Choisir sur le passé, c'est fragile.** Sur les cinq ETF, la stratégie
  retenue n'a été la meilleure en test qu'une fois (l'or). D'où l'intérêt de
  règles simples et d'attentes modestes.
* **Forex : à éviter avec ces stratégies.** Les trois bots retenus ont fini
  autour de zéro ou en perte, comme l'annonçaient les études récentes ; les
  trois paires écartées n'auraient rien rapporté non plus.
* **RSI(2) de Connors** : jamais retenu. Pertes faibles, mais rendement de
  0 à 4 % par an : peu convaincant après coûts.
* **Diversifier aide** : les bots crypto, actions, or et forex sont peu
  corrélés. Les poids égaux donnent le meilleur Sharpe (1,21) avec 15 % de
  perte maximale ; mais on ne peut pas choisir la méthode après coup. La
  parité de risque, fixée à l'avance, a donné trop de place au forex (53 % en
  moyenne) et au capital qui dort dans les bots en liquidités.

### Le vrai bot sur la plateforme virtuelle

`tradebot/virtual.py` imite une plateforme ccxt : bougies révélées au fil du
temps, soldes libres et réservés, ordres au marché avec frais et glissement,
**stops posés chez la plateforme qui se déclenchent seuls**, minimums d'ordre
et pannes simulées. Le programme réel (`Trader` et courtier réel) y a été
rejoué chaque jour de 2019 à 2026, pour les sept bots acheteurs :

* bitcoin, ether, S&P 500, Nasdaq, petites capitalisations, or : **mêmes
  ordres que le backtest**, au même nombre (57 pour bitcoin, 1 052 stops posés
  puis remontés) ;
* obligations 20 ans : le **coupe-circuit** a tout vendu à −45,7 % en octobre 2023,
  puis arrêté le bot comme prévu. Ce garde-fou, réglé pour la crypto, a ici
  figé la perte avant le rebond (−3,5 % par an au lieu de −1,9 %).

Le tableau de bord (`reports/labo.html`) montre tout cela : courbes,
tournoi détaillé, corrélations, répartition du portefeuille, simulation.

---

## Installation

Python 3.10 ou plus récent.

```bash
cd trading-bot
python -m venv .venv
source .venv/bin/activate          # Windows : .venv\Scripts\activate
pip install -r requirements-dev.txt
python -m pytest                   # 84 tests, sans accès réseau
```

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

### 2. Backtester

```bash
python -m tradebot backtest --data data/BTCUSDT-1d.csv --config config.example.yaml --report reports/btc.html
python -m tradebot backtest --data data/BTCUSDT-1d.csv --strategy trend --fee 0.008
python -m tradebot backtest --data data/BTCUSDT-1d.csv --param entry=40 --param exit=30 --start 2022-01-01
```

### 3. Vérifier la robustesse

```bash
# Sensibilité : un plateau de bons résultats est rassurant, un pic isolé ne l'est pas.
python -m tradebot sweep --data data/BTCUSDT-1d.csv --strategy donchian --grid entry=20,40,55,80,100 --grid exit=10,20,30,40

# Walk-forward : apprentissage sur 3 ans, test sur l'année suivante, puis décalage.
python -m tradebot walkforward --data data/BTCUSDT-1d.csv --strategy donchian \
    --grid entry=20,40,55,80,100,150 --grid exit=10,20,30,40,60
```

### 4. Le labo virtuel

```bash
# Données (crypto déjà téléchargée ci-dessus)
for s in SPY QQQ IWM TLT GLD; do
  python -m tradebot download --source yahoo --symbol $s --out data/$s-1d.csv
done
for p in EURUSD GBPUSD USDJPY AUDUSD USDCAD USDCHF; do
  python -m tradebot download --source fx --symbol $p --out data/$p-1d.csv
done

python -m tradebot lab                     # tournoi, portefeuille, simulation -> reports/labo.html
python -m tradebot lab --no-simulate       # plus rapide (quelques secondes)

# Le vrai bot sur la plateforme virtuelle, pour un marché et une stratégie au choix
python -m tradebot simulate --data data/QQQ-1d.csv --strategy tsmom --param target_vol=0.15 \
    --costs etf --symbol QQQ/USD --from 2019-01-01
```

Sans accès à Yahoo, `--source etf` utilise deux copies publiques de ses
données hébergées sur GitHub, recousues et vérifiées l'une contre l'autre ;
TLT et GLD s'y arrêtent fin 2025. `--costs crypto|etf|forex` choisit le
modèle de coûts d'une classe d'actifs pour `backtest`, `sweep`,
`walkforward` et `simulate`. Les stratégies vendeuses (`allow_short: true`)
ne servent qu'au labo : le bot papier ou réel les refuse.

### 5. Trading papier (à faire pendant au moins un à deux mois)

```bash
cp config.example.yaml config.yaml        # puis ajustez symbol, capital, frais
python -m tradebot check --config config.yaml
python -m tradebot run --config config.yaml          # boucle : un cycle après chaque clôture
python -m tradebot status --config config.yaml
```

Le mode papier lit les vrais prix de la plateforme, sans clé API, et simule les
ordres. Le journal des ordres est dans `state/trades.csv`, l'historique dans
`state/bot.log`.

Plutôt qu'une boucle permanente, on peut lancer un cycle par jour avec cron.
Les bougies journalières se clôturent à 00 h UTC :

```cron
CRON_TZ=UTC
2 0 * * * cd /chemin/vers/trading-bot && .venv/bin/python -m tradebot run --config config.yaml --once
```

Un cycle relancé sur une bougie déjà traitée ne fait rien : un double
lancement est sans danger. Deux instances ne peuvent pas tourner en même temps
(verrou).

### 6. Passage en réel

1. Vérifiez que la plateforme est autorisée là où vous résidez (par exemple,
   au Canada, la liste des ACVM ; en France, celle de l'AMF). Relevez aussi la
   grille de frais de **votre** compte et reportez-la dans `costs.fee_rate`.
2. Créez une clé API avec les droits **consulter** et **trader** uniquement,
   jamais **retirer**. Si possible, limitez-la à l'adresse IP de la machine
   qui fait tourner le bot.
3. Mettez les clés dans `.env` (voir `.env.example`), jamais dans `config.yaml`
   ni dans git.
4. Dans `config.yaml` : `mode: live`, un `capital` modeste, et
   `state_dir: state-live` (le bot refuse de mélanger l'état papier et l'état
   réel).
5. Lancez `python -m tradebot check --config config.yaml`.
6. Lancez avec `TRADEBOT_CONFIRM_LIVE=oui python -m tradebot run --config config.yaml`.
   Sans cette variable, le mode réel refuse de démarrer.
7. Le premier jour, vérifiez sur le site de la plateforme que l'ordre et le
   stop apparaissent comme prévu.

Notifications Telegram (facultatif) : créez un bot avec @BotFather, mettez
`TELEGRAM_BOT_TOKEN` et `TELEGRAM_CHAT_ID` dans `.env`, puis `notify.telegram:
true`.

## Sécurité en mode réel

* **Grand livre propre au bot** : il ne gère que `capital` et ce qu'il a
  lui-même acheté. Le reste du compte n'est jamais touché, et il ne vend
  jamais plus que ce qu'il possède.
* **Stop chez la plateforme** : la position reste protégée même si la machine
  s'éteint. Si la plateforme refuse le stop, il est vérifié à chaque bougie
  et la vente se fait au marché.
* **Aucun renvoi d'ordre** après une erreur réseau, car l'ordre est peut-être
  passé. Le bot s'arrête et prévient. Les lectures (prix, soldes) sont, elles,
  réessayées.
* **Rapprochement** : si le compte détient moins d'actif que ce que le bot
  croit avoir (vente manuelle, retrait), il s'arrête.
* **Coupe-circuit** : à −45 % depuis le sommet (pire perte historique du
  backtest : 38 %), il vend tout et s'arrête. Après vérification :
  `python -m tradebot reset-halt --config config.yaml`.
* **Données périmées** : pas d'ordre si la dernière bougie a plus de deux
  jours de retard.
* **Plafond d'ordre** optionnel (`max_order_value`), contre un bug qui
  voudrait acheter cent fois trop.
* **Journal complet** des ordres dans `trades.csv`. Il est utile pour la
  déclaration d'impôts, car chaque vente est généralement un événement
  imposable.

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
  risk.py          taille des ordres, seuils, coupe-circuit
  broker.py        exécution papier ou réelle (ccxt)
  live.py          cycle de trading
  state.py         état persistant, journal, verrou
  report.py        rapport HTML d'un backtest
  virtual.py       plateforme virtuelle et simulation du vrai bot
  lab.py           labo : tournoi, portefeuille de bots, références
  lab_report.py    tableau de bord HTML du labo
  cli.py           ligne de commande
lab.yaml           définition du labo (bots, candidates, coûts, règles)
tests/             84 tests, sur la plateforme virtuelle
```

Ajouter une stratégie : créer une classe héritant de `Strategy` (voir
`strategies/donchian.py`), avec `prepare()` pour les indicateurs et
`decide()` pour la décision à chaque clôture, puis l'enregistrer dans
`strategies/__init__.py`. Les tests de non-anticipation s'appliquent à toute
nouvelle stratégie qu'on y ajoute.

## Limites connues et pistes

* Le code n'a pas pu être essayé contre l'API réelle de Kraken depuis
  l'environnement de développement : il a été testé contre une fausse
  plateforme qui reproduit le comportement de ccxt. D'où l'importance de
  `check`, du papier, puis de petits montants.
* Le bot réel ne trade qu'un actif à la fois, et seulement la crypto au
  comptant (via ccxt). Pour les actions et le forex, il faudrait un
  connecteur de courtier (par exemple les comptes de démonstration d'Alpaca
  ou d'OANDA) : c'est la suite logique, après des mois de papier.
* Le labo ne rémunère pas les liquidités, ce qui désavantage les stratégies
  souvent hors marché, et son portage forex est forfaitaire (1 % par an).
* Les ordres sont au marché (frais « taker »). Des ordres limites (frais
  « maker », plus bas) réduiraient les coûts.
