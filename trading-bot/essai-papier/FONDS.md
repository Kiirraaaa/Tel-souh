# L'essai des fonds en bourse : le même bot, avec moins de frais

Argent fictif uniquement. Règles écrites le 22 décembre 2026, avant le premier
ordre. Toute règle changée remet les compteurs à zéro et est notée en bas.

## L'idée

En décembre 2026, 99 configurations ont été comparées au bot (voir le README).
Aucune n'est prouvée meilleure. Une seule chose aide sans rien avoir à deviner :
**payer moins de frais**. Cela grossit un gain ou réduit une perte, mais ne
garantit pas de gagner. Chez Kraken, chaque ordre coûte 0,80 %. Un fonds coté à
Toronto qui détient du bitcoin s'achète sans commission chez certains courtiers
canadiens, et peut être placé dans un CELI.

Le prix à payer : la bourse ferme la nuit et la fin de semaine, et nous n'avons
trouvé aucun courtier qui laisse à coup sûr le robot d'un particulier acheter ces
fonds. Le programme écrit donc une consigne le soir, et une personne passerait
l'ordre le lendemain.

## Les règles

* Mêmes réglages et même capital que le bot de l'essai (`essai.yaml`) : 500 USD
  pour le bitcoin (fonds FBTC), 500 USD pour l'ether (fonds FETH). Ce sont les
  fonds **de Toronto, en dollars canadiens** : Fidelity Advantage Bitcoin ETF et
  Fidelity Advantage Ether ETF.
* Le signal suit le prix de la crypto, jour et nuit. Il est calculé à la clôture
  de 0 h UTC (19 h ou 20 h à Toronto).
* L'ordre du soir est exécuté le lendemain à 10 h, heure de Toronto, au prix de
  la crypto à cette heure. Bourse fermée le lendemain : aucun ordre, tout est
  revu le soir suivant.
* Le stop n'est vérifié que le soir. S'il a été touché dans la journée, tout est
  vendu à la séance suivante, au prix du moment.
* Coûts supposés, à vérifier : par ordre, 0,23 % pour FBTC (moitié du dernier
  écart relevé entre prix d'achat et de vente, une seule fois) et 0,30 % pour
  FETH (moyenne de la mi-2025, rien de plus récent) ; par an, 0,35 % et 0,44 % de
  frais totaux du fonds.
* Soirée manquée : l'ordre déjà écrit est quand même exécuté, mais aucun autre
  n'est inventé après coup. Une cassure tombée ce soir-là n'est pas rattrapée,
  comme pour le bot : on attend la suivante.
* À −45 % depuis son sommet (vérifié le soir), la moitié concernée, bitcoin ou
  ether, vend tout et s'arrête ; l'autre continue.

## Sur le passé

`python -m tradebot.fonds rejouer` applique exactement ces règles aux prix de
Binance (coûts compris, avant impôt) :

| | Fonds en bourse | Kraken |
|---|---:|---:|
| 2022 → 17 décembre 2026 : gain par an | +12,0 % | +7,1 % |
| perte maximale | 18,8 % | 21,9 % |
| Sharpe | 0,63 | 0,42 |
| Juillet 2018 → 2021 : gain par an | +62,1 % | +53,6 % |
| perte maximale | 20,5 % | 22,0 % |

(Sharpe : le gain comparé aux secousses. Plus c'est haut, mieux c'est ; sous 1,
c'est faible.)

Ne pas retenir 12 %. En passant les ordres entre 9 h 30 et 15 h 30, le même
rejeu donne de 11,0 à 12,0 % ; en décalant les jours de bourse, l'étude trouve
de 8 à 13 %. Comptez plutôt **3 points de mieux que Kraken par an, en moyenne**
(entre 1 et 6 dans 9 tirages sur 10), soit environ 60 $ par an sur 2 000 $ (de
20 à 120 $). Une année donnée peut être pire : en 2020, le fonds aurait fait
+95 % et Kraken +97 %.

### Vérifié avec les vrais cours de Toronto

Le rejeu ci-dessus utilise le prix de la crypto en dollars américains. Le 23 décembre
2026, les mêmes ordres ont été rejoués aux vrais cours d'ouverture des fonds, en dollars
canadiens (4 janvier 2022 → 17 décembre 2026, mêmes coûts par ordre). FETH n'existe que
depuis octobre 2022 : sur toute la période, ce sont les fonds de Purpose (BTCC.B, ETHH.B) et
de CI (BTCX.B, ETHX.B).

| Moitié bitcoin, moitié ether, en $ CA | Par an | Perte maximale |
|---|---:|---:|
| Calcul théorique (prix de la crypto × dollar canadien) | +13,9 % | 18,5 % |
| Vrais cours, fonds de Purpose | +12,9 % | 20,6 % |
| Vrais cours, fonds de CI | +13,1 % | 20,3 % |
| Bot sur Kraken, converti en $ CA | +9,9 % | 23,1 % |

* **L'avantage sur Kraken est confirmé : environ 3 points par an**, pas les 4 du calcul
  théorique.
* Depuis octobre 2022, FBTC et FETH donnent +20,0 % par an aux vrais cours, contre +20,9 % en
  théorie et +14,5 % pour Kraken.
* **Le réel est toujours un peu moins bon que le calcul** : 1,0 point par an de moins (Purpose), 0,8 (CI)
  et 0,9 (Fidelity). Nous avions fixé la limite à 1 point avant de regarder : c'est juste à la limite.
* À l'ouverture, les fonds de bitcoin cotent le bon prix à 0,04 % près en moyenne, mais à 0,5 ou 0,6 %
  près un jour donné. FETH est moins bien tenu : environ 2 % d'écart un jour donné, sans sens net en
  moyenne, et des séances sans aucun échange.
* Le fonds perd chaque année un peu sur la crypto (frais). FBTC : 0,6 à 0,7 % par an depuis 2022.
  Les fonds de Purpose : environ 1,4 % par an.
* Acheter à la clôture au lieu de l'ouverture coûte 1,4 à 1,6 point par an.

## Les risques

* **Chute brutale** : le stop n'est regardé que le soir et la vente a lieu le
  lendemain à 10 h, ou le lundi. Une position entièrement investie aurait perdu
  environ 31 % entre le 11 mars 2020 au soir et le 13 mars au matin, le pire cas
  depuis juillet 2018. Kraken aurait vendu plus tôt.
* Le bot lui-même n'est pas prouvé gagnant depuis 2022 : payer moins de frais ne
  transforme pas une mauvaise règle en bonne règle.
* L'essai utilise le prix de la crypto en dollars américains, pas le vrai cours
  des fonds. Il ne voit ni leur écart réel, ni l'effet du dollar canadien (sur le
  passé, l'écart a été mesuré ci-dessus).

## À vérifier avant tout argent réel

* L'écart réel entre prix d'achat et de vente de FBTC et de FETH, en séance
  (0,46 % relevé une fois sur FBTC en décembre 2026, contre 0,13 % en 2025). Le
  gain diminue si le coût dépasse les hypothèses : à 0,50 % par ordre, le rejeu
  donne +10,6 % ; vers 1,1 %, l'avantage sur Kraken a disparu.
* **Que c'est le bon fonds.** Deux fonds américains portent les mêmes symboles,
  FBTC et FETH, et le FETH américain fait du « staking » (blocage des ethers
  contre un intérêt). Pour celui de Toronto, aucun document trouvé n'en parle : à
  confirmer dans son prospectus.
* L'espace disponible dans le CELI. Une perte dans un CELI ne se déduit pas et
  ne redonne pas de place. Beaucoup d'ordres peuvent le faire imposer comme une
  entreprise : une quinzaine par an semble peu, à confirmer avec un comptable.
* Un fonds coté en dollars américains peut coûter 1,5 % de change à chaque ordre
  (sauf compte qui garde des dollars américains) : le gain disparaît. Prendre la
  version en dollars canadiens.
* Si l'on voulait se passer des clics : certains courtiers (Questrade avec
  « Flows », Moomoo) annoncent des ordres automatiques. Piste non vérifiée.

## Fichiers

`fonds/etat.json` (comptes et consigne du soir), `fonds/ordres.csv`,
`fonds/comptes.csv` (à côté du bot sur Kraken, aux mêmes prix). Résumé :
`python -m tradebot.fonds bilan`.

## Changements

Aucun.
