# L'essai bourse : garder un fonds, ou le vendre quand la tendance casse ?

Argent fictif uniquement. Règles écrites le 23 décembre 2026, avant le premier
achat. Toute règle changée remet les compteurs à zéro et est notée en bas.

## D'où vient l'idée

Le bot ne connaît que la crypto. En décembre 2026, une étude a cherché ce qu'un robot
pourrait faire **en bourse**, avec des fonds de Toronto que l'on peut placer dans un
CELI. Quatre équipes ont lu les règles publiées et essayé 2 463 réglages sur les années
**avant 2013**. Les 12 règles retenues ont ensuite passé un seul examen sur janvier 2013 →
21 décembre 2026, avec des critères écrits d'avance (voir le README).

**Aucune ne bat le fonds S&P 500 gardé.** La moins mauvaise est un frein : vendre ce fonds
quand sa tendance d'un an casse, le racheter quand elle repart. Elle a fait un peu mieux que le
fonds monde gardé (+13,8 % contre +13,5 % par an), mais grâce au S&P 500, pas grâce au frein.

Alors pourquoi un essai ? Pour deux raisons :

* **Donner au bot crypto un adversaire honnête** : le même soir, combien aurait fait un
  simple fonds d'actions du monde entier ?
* **Suivre le frein en vrai.** Il sert surtout pendant une très longue chute, comme en
  2000-2002 ou en 2008. Il n'y en a pas eu d'aussi longue depuis 2013.

## Les quatre comptes

Chacun part avec 1 000 $ CA fictifs, le même jour.

| Compte | Ce qu'il fait |
|---|---|
| Monde gardé | achète XEQT (actions du monde entier) et n'y touche plus |
| Monde + bitcoin | 95 % XEQT, 5 % FBTC de Toronto ; quand le bitcoin a doublé, en vend la moitié, une seule fois |
| S&P 500 gardé | achète VFV et n'y touche plus |
| S&P 500 avec frein | VFV, tout, à moitié ou pas du tout |

La page de suivi calcule aussi **« 90 % monde + 10 % de bot »** : 900 $ dans le premier compte et
100 $ dans la version Toronto du bot ([FONDS.md](FONDS.md)), le même jour, puis plus rien n'est
déplacé. Sur le passé, cet usage du bot a rendu l'ensemble un peu plus calme, mais ce n'est pas
prouvé (voir le README). Le bot y compte pour son gain en %, sans l'effet du dollar canadien.

**Le frein** est revu une fois par mois, à la dernière séance :

* une moitié est investie si le S&P 500 (dividendes compris, en dollars américains) a
  fait mieux sur 12 mois que les bons du Trésor américain à 3 mois ;
* l'autre moitié, s'il est au-dessus de la moyenne de ses 12 dernières fins de mois ;
* le reste attend en argent, sans intérêt.

C'est le modèle « Downside Protection » d'Alpha Architect, avec leurs réglages. Une seule
différence avec l'étude : à moitié investi, le compte n'est pas remis à 50 % chaque mois.

**Les ordres** : décidés le soir, passés à la clôture de la séance suivante, 0,10 % de coût
par ordre. Après une soirée manquée, les séances sont rattrapées, mais un ordre n'utilise
jamais un prix déjà connu quand il est écrit. Si le S&P 500 du dernier jour du mois n'est
pas encore publié, la revue attend le passage suivant. Les cours viennent de Yahoo
Finance, dividendes compris. S'il corrige un cours ou inscrit un dividende dans les dix séances
qui suivent, les comptes sont corrigés au passage suivant, et c'est écrit. S'il n'a plus de cours
d'un fonds depuis plus de deux séances, le passage le signale comme une panne.

## Sur le passé

`python -m tradebot.bourse rejouer`, puis avec `--debut 1989-04-03 --fin 2012-12-31` (S&P 500 en
dollars canadiens, dividendes compris). Ici on suit l'indice ; le README suit un fonds, frais
compris : d'où 0,1 point d'écart.

| | Par an | Perte maximale | Sharpe |
|---|---:|---:|---:|
| **Janvier 2013 → décembre 2026** : garder | **+17,4 %** | 27,3 % | 1,04 |
| frein, revu à la fin du mois | +13,8 % | 17,7 % | 1,03 |
| frein, jour de revue moyen | +13,8 % | **25,6 %** | 0,95 |
| **Avril 1989 → décembre 2012** : garder | +8,4 % | 54,4 % | 0,53 |
| frein, revu à la fin du mois | +9,2 % | 20,8 % | 0,75 |
| frein, jour de revue moyen | +9,1 % | 20,3 % | 0,74 |

(« Jour de revue moyen » : la même règle, décalée de 0 à 20 séances ; on garde la valeur du
milieu.)

* **La perte de 17,7 % est un coup de chance.** La fin de mois de février 2020 tombait juste
  avant le pire du krach. Avec les autres jours de revue, le frein perd de 19 à 28 % (valeur du
  milieu : 25,6 %) ; neuf jours sur 21, il perd autant que garder.
* **Le frein coûte cher quand tout va bien** : 3,6 points par an depuis 2013. En 2019, il a
  raté plus de la moitié de la hausse.
* **Il a servi pendant deux longues chutes** (2000-2002 et 2008). En 2022, il a perdu moins
  (14 % au lieu de 22 %), mais il a raté le rebond et fini 9 % derrière. Pareil en 2020. Deux
  réussites, c'est peu.
* **Sans robot, on obtient presque pareil depuis 2013** : 70 % en fonds S&P 500 et 30 % en argent,
  remis à niveau une fois par an, donnaient +12,3 % par an et 19,3 % de perte maximale. Avant
  2013, en revanche, ce mélange perdait 41,2 %.

## Comment on juge

* **Le bot crypto** : regardé à côté de « Monde gardé », en pourcentage, à chaque bilan du
  match (décembre 2027, 2028, 2029). S'il rapporte moins avec des chutes plus fortes, il ne
  sert à rien.
* **Le frein** : seulement après une chute d'au moins 20 % du compte « S&P 500 gardé », une
  fois celui-ci revenu à son sommet. On compare du jour du sommet au jour du retour. Réussi si sa
  pire baisse est au plus les deux tiers de celle du compte gardé, et s'il finit au-dessus d'un
  mélange 70 % S&P 500, 30 % argent, remis à niveau chaque fin d'année. Sur le passé, il aurait
  réussi une fois sur quatre (2000-2013, mais pas 1990, 2020 ni 2022). L'attente peut être longue :
  treize ans après 2000. Avant cela, rien à conclure.
* **90 % monde + 10 % de bot** : utile si, en décembre 2029, il a gagné au moins autant que « Monde
  gardé » avec une pire baisse plus petite. Même alors, trois ans ne prouvent pas grand-chose.
* **Attente honnête** : en année normale, le frein finit égal ou derrière.

## Avant tout argent réel

* Aucun courtier trouvé ne laisse à coup sûr le robot d'un particulier acheter ces fonds :
  une personne passerait l'ordre, une à deux fois par an en moyenne (aucune fois certaines années,
  neuf fois en 1994).
* Les frais annuels des fonds sont déjà dans les cours. L'impôt américain prélevé sur les
  dividendes l'est aussi dans ceux des fonds, mais pas dans le rejeu, qui suit l'indice.
* Le bitcoin à 5 % peut perdre presque tout : c'est environ 5 % du compte.

## Fichiers

`bourse/etat.json` (comptes, frein, ordres en attente), `bourse/ordres.csv`,
`bourse/comptes.csv` (une ligne par séance). Résumé : `python -m tradebot.bourse bilan`.

## Changements

Aucun.
