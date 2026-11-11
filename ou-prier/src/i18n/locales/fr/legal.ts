export const guidelines = {
  title: 'Charte de contribution',
  intro:
    'Cette carte repose sur la confiance : celle des personnes qui cherchent un lieu, et celle des responsables qui ouvrent leur porte. En contribuant, vous vous engagez à ce qui suit.',
  rule1:
    "N'ajoutez que des lieux où la prière est réellement possible, de préférence après en avoir parlé au responsable.",
  rule2:
    "Respectez la loi locale. Dans certains pays ou provinces (au Québec notamment), la prière dans les établissements publics et dans l'espace public est encadrée : n'ajoutez pas de lieu où elle est interdite.",
  rule3:
    "Aucune donnée personnelle : pas de nom de personne, pas de numéro de téléphone privé, pas d'adresse de domicile.",
  rule4:
    "Décrivez le lieu avec vos propres mots. Ne recopiez pas d'informations depuis Google Maps ou d'autres services.",
  rule5:
    'Restez respectueux : pas d’insulte, de publicité ni de contenu sans rapport avec la prière.',
  rule6:
    "Le responsable d'un lieu peut demander son retrait à tout moment ; le lieu est alors retiré de la carte.",
  rule7:
    'Les lieux que vous ajoutez sont publiés sous licence libre ODbL, comme OpenStreetMap, afin que la communauté puisse les réutiliser.',
  rule8:
    'Les contenus signalés à plusieurs reprises sont masqués automatiquement. Les abus répétés entraînent le blocage des contributions.',
  accept: "J'accepte la charte",
  accepted: 'Charte acceptée',
};

export const privacy = {
  title: 'Confidentialité et sources',
  notTitle: "Ce que l'application ne fait pas",
  notBody:
    "Pas de compte obligatoire, pas de publicité, pas d'outil de mesure d'audience, pas de revente de données.",
  locationTitle: 'Votre position',
  locationBody:
    "Elle sert à centrer la carte, à trier les lieux par distance et à calculer les horaires de prière. Elle est traitée sur votre téléphone et n'est envoyée à aucun serveur.",
  networkTitle: 'Ce qui est transmis',
  networkBody:
    "Pour s'afficher, la carte demande des images et la liste des lieux pour la zone visible : un rectangle, jamais votre position exacte. Comme pour tout site web, les services contactés voient votre adresse IP : le fournisseur du fond de carte, les serveurs OpenStreetMap (Overpass) pour les mosquées, Photon (komoot) lorsque vous recherchez une ville, et la base de données partagée de l'application lorsqu'elle est activée.",
  contributionsTitle: 'Vos contributions',
  contributionsBody:
    "Lorsque vous ajoutez, confirmez ou signalez un lieu, un identifiant anonyme est créé — sans courriel ni numéro de téléphone — pour limiter les abus. Il n'est jamais montré aux autres utilisateurs. Vous pouvez effacer vos données dans Réglages › Mes données.",
  sourcesTitle: 'Sources et licences',
  sourcesBody:
    "Fond de carte et lieux marqués « OpenStreetMap » : © les contributeurs d'OpenStreetMap, données sous licence ODbL. Les lieux ajoutés par la communauté sont publiés sous la même licence. Horaires de prière calculés avec la bibliothèque Adhan. Recherche de villes : Photon, par komoot.",
  osmCopyright: 'Licence OpenStreetMap',
  contactTitle: 'Contact',
  contactBody: 'Une question, une demande de retrait ou de suppression de données : {email}',
};
