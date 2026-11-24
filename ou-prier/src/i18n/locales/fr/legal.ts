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
    'Elle sert à centrer la carte, à trier les lieux par distance et à calculer les horaires de prière. Ces calculs sont faits sur votre téléphone : vos coordonnées ne sont jamais envoyées à un serveur.',
  networkTitle: 'Ce qui est transmis',
  networkBody:
    "Pour s'afficher, la carte demande au fournisseur du fond de carte les images de la zone affichée. Sur iPhone, ce fond de carte est fourni par Plans d'Apple : Apple reçoit donc les zones affichées, comme pour toute application qui utilise sa carte, sauf si vous choisissez OpenStreetMap dans les réglages ou si la carte d'Apple ne peut pas s'afficher : le fond vient alors d'OpenStreetMap, comme sur Android et sur le web. Quand la carte est centrée sur vous, ce fournisseur peut donc savoir dans quel quartier vous vous trouvez — à quelques centaines de mètres près — sans recevoir vos coordonnées. Les listes de lieux sont demandées pour des zones bien plus larges (plusieurs kilomètres). Comme pour tout site web, les services contactés voient aussi votre adresse IP et le nom de l'application : le fournisseur du fond de carte, les serveurs OpenStreetMap (Overpass) pour les mosquées, Photon (komoot) lorsque vous recherchez une ville, et la base de données partagée de l'application lorsqu'elle est activée.",
  contributionsTitle: 'Vos contributions',
  contributionsBody:
    "Lorsque vous ajoutez, confirmez ou signalez un lieu, un identifiant anonyme est créé — sans courriel ni numéro de téléphone — pour limiter les abus. Il n'est jamais montré aux autres utilisateurs, qui ne voient que le jour (jamais l'heure) d'une contribution. Une fois créé, cet identifiant accompagne vos demandes à la base partagée, pour reconnaître vos lieux et vos confirmations. Vous pouvez effacer vos données dans Réglages › Mes données.",
  sourcesTitle: 'Sources et licences',
  sourcesBody:
    "Lieux marqués « OpenStreetMap », et fond de carte sur Android, sur le web ou sur iPhone si vous le choisissez : © les contributeurs d'OpenStreetMap, données sous licence ODbL. Sinon, sur iPhone, le fond de carte est fourni par Plans d'Apple. Les lieux ajoutés par la communauté sont publiés sous la même licence. Horaires de prière calculés avec la bibliothèque Adhan. Recherche de villes : Photon, par komoot.",
  osmCopyright: 'Licence OpenStreetMap',
  contactTitle: 'Contact',
  contactBody: 'Une question, une demande de retrait ou de suppression de données : {email}',
};
