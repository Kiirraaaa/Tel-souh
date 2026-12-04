# Recueils de hadiths

Fichiers extraits du paquet npm [hadith](https://github.com/faressoft/hadith) version 1.3.0
(faressoft, code sous licence MIT).

- `index.json` : pour chaque recueil, les numéros des hadiths, le recueil d'origine quand il est
  cité, et le texte arabe réduit à des mots normalisés. C'est ce fichier que l'app range en
  mémoire (dans un fil séparé) pour reconnaître un hadith cité. Les mots sont normalisés par la
  fonction `qWords` de `index.html` : si elle change, ce fichier doit être régénéré.
- `<recueil>/ar-N.json` et `<recueil>/en-N.json` : texte arabe complet et traduction anglaise,
  par tranches de 400 hadiths, chargées seulement quand un hadith est affiché.

Recueils : Sahih al-Bukhari (7 277), Sahih Muslim (7 368), Riyad as-Salihin (1 896), les 40
hadiths d'an-Nawawi (42) et 40 hadiths qudsi.

Le texte arabe des hadiths appartient au domaine public. Les traductions anglaises restent la
propriété de leurs traducteurs et éditeurs : elles sont reproduites telles quelles, pour un usage
personnel et non commercial, et devront faire l'objet d'une vérification des droits avant toute
diffusion publique de l'application.

## Traductions françaises

`<recueil>/fr-N.json` : traduction française de Sahih al-Bukhari, Sahih Muslim, des 40 hadiths
d'an-Nawawi et des 40 hadiths qudsi, tirée de [hadith-api](https://github.com/fawazahmed0/hadith-api)
(fawazahmed0, base placée dans le domaine public par son auteur). Riyad as-Salihin n'y figure pas.

Les fichiers suivent le même ordre que `ar-N.json` : chaque hadith de la base a été rapproché du
nôtre par son texte arabe, et non par son numéro, les deux numérotations divergeant dans environ
5 % des cas. Résultat du rapprochement : 7 207 hadiths sur 7 277 pour al-Bukhari, 7 021 sur 7 368
pour Muslim, 42 sur 42 et 40 sur 40 pour les deux petits recueils ; les autres restent vides.

Le traducteur n'est pas indiqué par la base, et le texte paraît dérivé des traductions anglaises.
L'app le présente donc comme une traduction non officielle. Droits à vérifier avant toute diffusion
publique, comme pour l'anglais.

## HadeethEnc : hadiths traduits et expliqués

Dossier `enc/` : les 1 790 hadiths disponibles en français sur [HadeethEnc.com](https://hadeethenc.com/fr/home)
(Encyclopédie des paroles prophétiques traduites), récupérés par son interface publique : texte
arabe (`ar-N.json`), traduction française relue (`fr-N.json`), explication et enseignements
(`ex-N.json`), thèmes, attribution et degré d'authenticité (`meta.json`). C'est la source de
référence de l'app pour le français ; elle est citée partout où son texte est affiché.

`enc/link.json` relie nos hadiths aux siens, par comparaison des textes arabes (part des mots du
matn retrouvée chez nous, pondérée par leur rareté, et ordre des mots) :

- niveau 2, même texte : 1 221 de nos hadiths (527 de Riyad as-Salihin, 376 d'al-Bukhari, 270 de
  Muslim, 37 d'an-Nawawi, 11 qudsi). L'app affiche alors la traduction de HadeethEnc. Un hadith
  nettement plus long que celui de HadeethEnc n'entre pas dans ce niveau : la traduction n'en
  couvrirait qu'une partie ;
- niveau 1, même hadith dans une version proche ou plus longue : 1 413 de nos hadiths. L'app garde
  sa propre traduction et renvoie à la version expliquée, sans la présenter comme la traduction du texte.

463 hadiths de HadeethEnc ne figurent dans aucun de nos cinq recueils (ils viennent d'autres
recueils : Abû Dâwud, at-Tirmidhî, Ahmad…). Ils se lisent dans l'onglet Hadiths, mais ne font pas
encore partie de l'index de reconnaissance.

## Table « même parole » (`same.json`)

Une même parole figure souvent dans plusieurs recueils, et plusieurs fois dans un même recueil.
`same.json` relie ces hadiths entre eux : `{"cols":[…],"g":[[recueil, position, recueil, position, …], …]}`,
un tableau par groupe, les membres rangés al-Bukhari, Muslim, an-Nawawi, Riyad as-Salihin, qudsi.

Elle est calculée hors de l'app, à partir des mots normalisés de `index.json` :

- la chaîne de transmission en tête de chaque hadith est écartée, pour ne comparer que les paroles ;
- deux hadiths sont reliés quand leurs paroles se recouvrent à 75 % au moins, du début à la fin :
  une version nettement plus longue ou plus courte n'est pas reliée ;
- les entrées qui renvoient au hadith précédent (« بهذا الإسناد مثله », « نحوه ») ne sont reliées à rien ;
- chaque hadith rejoint le premier hadith du groupe auquel il ressemble le plus, jamais un hadith de
  proche en proche : un groupe ne réunit que des textes comparés directement au même texte.

Résultat : 1 482 groupes, 3 395 hadiths reliés, dont 1 019 groupes à cheval sur plusieurs recueils.
La règle est volontairement prudente : deux versions proches mais pas identiques restent séparées.

L'app s'en sert pour citer tous les recueils d'un hadith reconnu (« al-Bukhari n° 6018 · Muslim n° 47 b »),
pour proposer « Même hadith dans » sur la page d'un hadith, et pour ne montrer qu'une fois une même
parole dans la recherche. La reconnaissance pendant l'écoute n'en dépend pas.

## Les livres d'al-Bukhari et de Muslim

Dans l'onglet Hadiths, Sahih al-Bukhari s'ouvre sur ses 97 livres et Sahih Muslim sur ses 56 livres
(l'introduction de Muslim n'est pas dans l'app). Le découpage est celui de sunnah.com, repris des
métadonnées du jeu « hadith-api » (`sections` et `section_details`) : premier numéro de chaque livre.
Les titres sont traduits en français pour l'app : ce n'est pas une traduction officielle.

La table est dans `index.html` (`H_PARTS`). Un hadith est rangé dans le livre dont la plage contient
son numéro :

- al-Bukhari : la plage et le livre indiqué pour chaque hadith concordent partout (7 278 vérifiés) ;
- Muslim : environ 200 hadiths sur 7 219 (2,8 %) portent le numéro d'un hadith placé plus tôt dans le
  recueil (une reprise, comme « 389 f » imprimé dans le livre des mosquées). L'app les range avec le
  numéro qu'ils portent, donc à côté du hadith qu'ils reprennent, et non là où ils sont imprimés.

Riyad as-Salihin n'est pas découpé : ses chapitres ne figurent pas dans les données de l'app.

## « Ressemblance incertaine »

Un imam cite souvent un hadith de mémoire, ou dans la version d'un recueil que l'app n'a pas
(Ibn Hibban, al-Bayhaqi, at-Tabarani…). La reconnaissance mot pour mot ne peut alors rien
relier. Pour ces hadiths, signalés par l'IA mais restés sans lien, l'app cherche dans tous ses
textes (les cinq recueils et HadeethEnc) celui qui partage avec le passage au moins quatre mots
rares, proches les uns des autres. Le résultat est affiché à part, en pointillés, sous le nom
« Ressemblance incertaine » : ce n'est pas une référence. Il n'apparaît ni dans le résumé, ni
dans le texte partagé ou exporté, et n'est jamais calculé pendant l'écoute.

Réglage des seuils (quatre mots rares, score d'au moins 22) sur 400 citations simulées :
extraits de 14 à 27 mots tirés des recueils, un quart des mots retirés, un dixième remplacés,
entourés de mots sans rapport.

- Quand le hadith est dans l'app : 121 rapprochements proposés, tous justes ; les autres
  extraits, trop abîmés, ne reçoivent rien.
- Quand le hadith n'est pas dans l'app : 6 rapprochements proposés à tort sur 400 (1,5 %).

Ces chiffres viennent d'une simulation, pas de khutbas réelles : d'où le nom et l'avertissement.
