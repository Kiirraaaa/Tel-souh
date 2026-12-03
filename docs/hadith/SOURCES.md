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
