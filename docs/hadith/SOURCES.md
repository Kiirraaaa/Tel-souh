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
