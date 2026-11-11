export const common = {
  appName: 'Où Prier',
  ok: 'OK',
  yes: 'Oui',
  no: 'Non',
  cancel: 'Annuler',
  close: 'Fermer',
  save: 'Enregistrer',
  delete: 'Supprimer',
  edit: 'Modifier',
  retry: 'Réessayer',
  back: 'Retour',
  optional: 'facultatif',
  loading: 'Chargement…',
};

export const tabs = {
  map: 'Carte',
  prayers: 'Prières',
  settings: 'Réglages',
};

export const time = {
  today: "aujourd'hui",
  daysAgo_one: 'il y a {count} jour',
  daysAgo_other: 'il y a {count} jours',
  weeksAgo_one: 'il y a {count} semaine',
  weeksAgo_other: 'il y a {count} semaines',
  monthsAgo_one: 'il y a {count} mois',
  monthsAgo_other: 'il y a {count} mois',
  yearsAgo_one: 'il y a {count} an',
  yearsAgo_other: 'il y a {count} ans',
};

export const compass = {
  N: 'N',
  NE: 'NE',
  E: 'E',
  SE: 'SE',
  S: 'S',
  SW: 'SO',
  W: 'O',
  NW: 'NO',
};

export const errors = {
  network: 'Connexion impossible. Vérifiez votre réseau et réessayez.',
  rate_limited: "Vous avez beaucoup contribué aujourd'hui. Réessayez demain.",
  forbidden: "Cette action n'est pas autorisée.",
  not_found: "Ce lieu n'existe plus.",
  invalid: 'Certaines informations ne sont pas valides.',
  duplicate: 'Ce lieu semble déjà figurer sur la carte, tout près.',
  withdrawn:
    'Un lieu a été retiré de la carte à cet endroit, à la demande de son responsable. Il ne peut pas y être ajouté de nouveau.',
  unavailable: 'Service momentanément indisponible. Réessayez plus tard.',
  unknown: "Une erreur s'est produite. Réessayez.",
};

export const category = {
  mosque: 'Mosquée',
  prayer_room: 'Salle de prière',
  multifaith: 'Salle multiconfessionnelle',
  shop: 'Commerce',
  restaurant: 'Restaurant ou café',
  mall: 'Centre commercial',
  education: 'Université ou école',
  health: 'Hôpital ou clinique',
  transport: 'Gare ou aéroport',
  library: 'Bibliothèque',
  community: 'Centre communautaire',
  workplace: 'Bureau ou coworking',
  outdoor: 'Extérieur',
  other: 'Autre lieu',
};

export const amenity = {
  dedicated: 'Espace dédié',
  ask_staff: 'Sur demande',
  women_space: 'Espace femmes',
  wudu: 'Ablutions possibles',
  prayer_mats: 'Tapis disponibles',
  quiet: 'Endroit calme',
  wheelchair: 'Accessible en fauteuil',
  no_purchase: "Sans obligation d'achat",
  jumuah: "Jumu'a",
  parking: 'Stationnement',
};

export const trust = {
  reference: 'OpenStreetMap',
  personal: 'Sur cet appareil',
  confirmed: 'Confirmé',
  new: 'Nouveau · non vérifié',
  stale: 'À revérifier',
  hidden: 'Masqué',
  hiddenHint:
    "Ce lieu a été masqué à la suite de signalements : les autres personnes ne le voient plus. Vous pouvez le corriger ou le supprimer ; il ne réapparaîtra qu'après vérification par la modération.",
  ownerConsent: 'Accord du responsable',
  confirmations_one: '{count} personne a prié ici',
  confirmations_other: '{count} personnes ont prié ici',
  lastConfirmed: 'dernière confirmation {ago}',
  staleHint: 'Aucune confirmation récente : vérifiez sur place avant de vous déplacer.',
  newHint: "Personne d'autre n'a encore confirmé ce lieu.",
};
