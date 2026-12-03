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
