# Notes de conception de l'interface

Deux documents de travail écrits pendant la refonte de l'interface (novembre 2026), gardés ici
pour ne pas refaire la recherche. Ils sont en anglais, comme le code.

- [`apple-reference.md`](apple-reference.md) — ce que font et recommandent les applications
  d'Apple (typographie, couleurs, matières, ressorts d'animation, retours haptiques, feuille de
  Plans…), avec la provenance de chaque chiffre : dit par Apple, valeur connue d'un tiers, ou
  estimation à vérifier sur un appareil.
- [`toolbox-expo58.md`](toolbox-expo58.md) — les API disponibles dans ce projet (Expo SDK 58,
  Expo Go), vérifiées une par une dans les sources installées : barre d'onglets native,
  en-têtes, verre et flou, SF Symbols, Reanimated 4, gesture-handler 3, react-native-maps,
  clavier. La section « Not verified » liste ce que seul un iPhone peut confirmer.

À savoir en les lisant :

- ils décrivent l'état des bibliothèques à la date indiquée en tête ; après une montée de
  version d'Expo, revérifiez dans `node_modules` avant de vous y fier ;
- les chemins `DL/…` et `dl-apple/…` renvoient à des copies de travail qui n'ont pas été
  conservées (paquets téléchargés, extraits compilés) ;
- les règles qui en ont été tirées pour ce projet sont résumées dans [`AGENTS.md`](../../AGENTS.md).
