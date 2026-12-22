# L'essai des krachs éclairs : acheter la panique avec l'argent qui dort

Argent fictif uniquement. Règles écrites le 22 décembre 2026, avant le premier
achat. Toute règle changée remet les compteurs à zéro et est notée en bas.

## D'où vient l'idée

En décembre 2026, environ 12 300 réglages ont été essayés : figures de
chandelles, carnet d'ordres, flux des ordres, day trading des livres, IA,
stratégies publiques de GitHub, articles de recherche (voir le README). Les 26
meilleures règles ont passé un seul examen sur 2025-2026, deux années mises de côté
pendant toute la recherche. **Aucune n'est prouvée meilleure que le bot.** Une
seule idée ressort : acheter juste après une chute brutale, et revendre quelques
heures plus tard. Deux recherches l'ont trouvée, mais sur les mêmes prix et presque
les mêmes jours : ce n'est pas une double preuve.

Le bot n'est investi qu'une petite partie du temps. Le reste de l'argent attend :
c'est lui qui sert ici.

## Les règles

* **Le signal** : le prix est au moins 8 % sous son plus haut des 2 dernières
  heures, et le volume de ces 2 heures dépasse 5 fois son niveau habituel
  (médiane des 30 derniers jours). Vérifié à chaque clôture de 5 minutes.
* **L'achat** : une minute après, avec tout l'argent que le bot n'utilise pas sur
  cette crypto, plus ou moins le résultat des krachs précédents. S'il en reste
  moins de 20 %, pas d'achat.
* **La vente** : 4 heures après le dernier signal, quel que soit le prix. Aucun
  stop : un achat peut perdre 15 % ou plus avant la vente.
* **Le prix** : celui des vrais échanges de Kraken, une minute après la décision,
  du même côté. C'est ce que d'autres ont réellement payé en pleine panique.
* **Les frais** : 0,80 % par ordre, comme le bot, soit 1,6 % pour un
  aller-retour.
* **Un seul compte** : ce qu'un krach fait gagner ou perdre change aussi la somme
  que le bot place ensuite. Le bot investit toujours la même part du compte.
* **L'arrêt** : une crypto s'arrête quand ses krachs ont fait perdre 25 % à son
  compte. Elle ne repart pas toute seule.
* Au départ, 500 USD par crypto, ceux du bot de l'essai (`essai.yaml`).

Un passage par soir suffit : le programme relit les bougies de 5 minutes parues
depuis la veille, dans l'ordre, sans regarder la suite. Kraken en donne 60 heures.
Après une absence plus longue, le trou n'est pas surveillé, et le programme le dit.

Limite connue : si le bot achetait à minuit pendant qu'un achat de krach est encore
ouvert, le même argent servirait deux fois jusqu'à la revente. Sur le passé, ce
n'est jamais arrivé.

## Sur le passé

`python -m tradebot.krach rejouer` applique ces règles aux prix de Binance, avec un
écart défavorable de 0,20 % par ordre en plus des frais. Chaque période repart de
500 USD par crypto :

| | Bot seul | Bot + krachs | Achats | Gain moyen par achat |
|---|---:|---:|---:|---:|
| Juillet 2018 → 2021 | +53,7 % par an | **+44,2 %** | 40 | −1,1 % |
| 2022 → 2024 | +12,4 % | +13,5 % | 25 | +0,2 % |
| 2025 → 21 décembre 2026 | +1,9 % | +7,5 % | 10 | +2,0 % |
| *Tout, sans remise à zéro* | +24,1 % | **+22,2 %** | 50 | −0,5 % |

* **Sur toute la durée, aux frais de Kraken, l'idée fait perdre de l'argent.**
  L'ether atteint l'arrêt dès septembre 2019 et n'achète plus aucun krach ensuite.
* **Ne retenez pas la troisième ligne** : plus de la moitié de l'avance vient d'un
  seul jour, le 10 octobre 2025. Sans ce jour et le 6 février 2026, il n'en reste
  presque rien (+2,3 % contre +1,9 %).
* **Ce sont les frais qui décident.** Même règle, avec le même écart de 0,20 % :

| Frais par ordre | Juillet 2018 → 2021 | 2022 → 2024 | 2025 → 2026 |
|---|---:|---:|---:|
| 0,80 % (Kraken) | −9,5 points par an | +1,1 | +5,6 |
| 0,40 % | +1,7 | +4,5 | +8,3 |
| 0,25 % | +5,6 | +5,9 | +9,3 |

(Différence avec le bot seul, qui paie les mêmes frais.)

* **Et chez NDAX ?** Frais de 0,20 %, mais un écart de prix bien plus large pendant une
  chute. En comptant 0,20 % de frais et 0,50 % d'écart par ordre de krach, et le coût
  normal de NDAX pour le bot, l'avance serait de −0,6, +3,7 et +7,7 points par an sur
  les trois périodes. Cet écart de 0,50 % repose sur une seule chute, celle des 4 et
  5 décembre 2026. Ses trois signaux y auraient donné −1,6 %, −2,7 % et +5,5 % après
  frais, à peine mieux ou moins bien que chez Kraken (−0,6 %, −2,7 % et +5,1 % en
  dollars canadiens). L'essai reste donc chez Kraken. NDAX n'est de toute façon pas
  utilisable avant d'avoir vérifié son autorisation (README, « Choisir une plateforme »).

Contrôle sur les vrais échanges de Kraken, une minute après chaque décision, pour
tous les signaux, même ceux où l'argent n'était pas libre :

| | Signaux | Avant frais | Après frais | Gagnants |
|---|---:|---:|---:|---:|
| Juillet 2018 → 2021 | 77 | +2,1 % | +0,5 % | 40 |
| 2022 → 2024 | 28 | +2,5 % | +0,9 % | 19 |
| 2025 → 2026 | 10 | +4,3 % | +2,6 % | 7 |

Le rebond existe donc à chaque période, mais il est petit. Ensemble, les 115 signaux
rapportent +0,8 % après frais, soit 1,7 fois l'erreur type : le hasard peut encore
l'expliquer. Le pire achat perd 10,7 %.

## Comment on juge

* Après **20 jours de krach** (bitcoin et ether le même jour comptent pour un), ou
  le 22 décembre 2029 si l'on n'y est pas encore.
* Le gain d'un jour est la moyenne des `gain_pct` des achats dont le signal tombe ce
  jour-là (heure UTC).
* Réussi si le gain moyen par jour de krach, frais compris, est positif et vaut au
  moins 2 fois son erreur type (écart-type ÷ √ du nombre de jours). Sinon :
  « non concluant », et rien ne change dans le bot.
* **Attente honnête** : il y a eu 2 à 4 jours de krach par an de 2023 à 2026
  (13 à 22 par an avant). Il faudra des années, et le résultat le plus probable est
  « non concluant ».

## Avant tout argent réel

* Il faudrait un programme qui surveille le marché en continu. Le bot actuel passe
  au mieux toutes les 15 minutes ; avec 30 minutes de retard, l'avantage de
  2025-2026 disparaît.
* Pendant un krach, une plateforme peut ralentir ou refuser des ordres. L'essai ne
  le voit pas.
* Il faudrait une plateforme moins chère que Kraken, et vérifier les prix qu'elle
  donne pendant un vrai krach. C'est la première chose à chercher.

## Fichiers

`krach/etat.json` (argent libre, achat en cours), `krach/krachs.csv` (un
achat-revente par ligne), `krach/comptes.csv` (bot seul, et bot + krachs). Résumé :
`python -m tradebot.krach bilan`.

## Changements

Aucun.
