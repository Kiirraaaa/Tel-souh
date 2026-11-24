export const map = {
  locate: 'Centrer sur ma position',
  add: 'Ajouter un lieu',
  search: 'Rechercher une ville ou une adresse',
  groupAll: 'Tous',
  groupMosques: 'Mosquées',
  groupOthers: 'Autres lieux',
  sheet: 'Liste des lieux',
  sheetHint: 'Touchez pour changer la hauteur de la liste.',
  sheetCollapsed: 'réduite',
  sheetHalf: 'à mi-hauteur',
  sheetFull: 'plein écran',
  filtersLabel: 'Filtres',

  nearby_one: '{count} lieu',
  nearby_other: '{count} lieux',
  empty: 'Aucun lieu connu dans cette zone',
  emptyHint: "Déplacez la carte, ou ajoutez le premier lieu où l'on peut prier ici.",
  emptyFiltered: 'Aucun lieu ne correspond à ces filtres',
  clearFilters: 'Effacer les filtres',
  zoomIn: 'Zoomez pour afficher les lieux.',
  loading: 'Recherche des lieux…',
  osmError: "Les mosquées d'OpenStreetMap n'ont pas pu être chargées.",
  osmPartial: "Une partie des mosquées d'OpenStreetMap n'a pas pu être chargée.",
  osmStale: 'Mosquées affichées depuis une copie enregistrée.',
  communityError: "Les lieux partagés n'ont pas pu être chargés.",
  tilesError: 'Le fond de carte ne se charge pas. Vérifiez votre connexion.',

  locationTitle: 'Trouver les lieux autour de vous',
  locationBody:
    'Vos coordonnées restent sur votre téléphone : elles servent à centrer la carte et à calculer les distances. Seule la zone de carte affichée est demandée aux serveurs.',
  locationAllow: 'Utiliser ma position',
  locationChooseCity: 'Choisir une ville',
  locationDenied:
    'Accès à la position refusé. Autorisez-le dans les réglages du téléphone, ou choisissez une ville.',
  manualLocation: 'Autour de {label}',

  walk: '{duration} à pied',
  reachComfortable: 'Atteignable à temps',
  reachTight: 'Juste à temps',
  reachTooFar: 'Trop loin pour {prayer}',
  unnamed: 'Sans nom',
  details: 'Détails',
  placePage: 'Fiche',
  closePlace: 'Fermer la fiche',
  linkCopied: 'Lien copié : {link}',
  osmCredit: 'Mosquées : données OpenStreetMap, © ses contributeurs, sous licence ODbL.',

  visitQuestion: 'Avez-vous pu prier à « {name} » ?',
  visitThanks: 'Merci, votre confirmation aide les autres.',
  visitNoted: "C'est noté, merci.",
  visitFailed: "Votre réponse n'a pas pu être enregistrée. Réessayez quand vous aurez du réseau.",

  deviceModeTitle: 'Mode personnel',
  deviceModeBody:
    "Les lieux que vous ajoutez restent sur ce téléphone. Le partage entre utilisateurs s'active en configurant la base de données (voir le fichier README).",
};

export const place = {
  notFoundTitle: 'Lieu introuvable',
  notFoundBody: "Ce lieu n'existe plus ou a été retiré.",
  backToMap: 'Retour à la carte',
  directions: 'Itinéraire',
  prayedHere: "J'ai prié ici",
  prayedHereDone: 'Vous avez prié ici',
  prayedHereHint: 'Confirme aux autres que ce lieu est toujours valable.',
  share: 'Partager',
  shareText: '{name} — un lieu où prier',
  report: 'Signaler',
  hide: 'Masquer ce lieu',
  hidden: 'Lieu masqué.',
  deleteTitle: 'Supprimer ce lieu ?',
  deleteBody: 'Cette action est définitive.',
  access: 'Accès et consignes',
  hours: 'Horaires',
  address: 'Adresse',
  amenities: 'Sur place',
  info: 'Informations',
  noDetails: "Aucune précision pour l'instant.",
  qibla: 'Qibla : {bearing}',
  distanceLine: '{distance} · {duration} à pied',
  osmSource: 'Source : OpenStreetMap. Une erreur ? Vous pouvez la corriger sur openstreetmap.org.',
  viewOnOsm: 'Voir sur OpenStreetMap',
  website: 'Site web',
  ownerQuestion: 'Vous êtes responsable de ce lieu ?',
  ownerAction: 'Demander le retrait',
  etiquetteTitle: 'Bon à savoir',
  etiquette:
    "Présentez-vous, demandez avant de vous installer, restez bref et discret, laissez l'endroit propre. Un responsable qui accueille rend service : remerciez-le.",
  mineNote: 'Vous avez ajouté ce lieu.',
  legalCaution:
    "Vérifiez les règles locales : dans certains pays ou provinces (au Québec notamment), la prière dans les établissements publics et dans l'espace public est encadrée par la loi.",
};

export const add = {
  titleNew: 'Ajouter un lieu',
  titleEdit: 'Modifier le lieu',
  editResetHint:
    "Si vous changez le nom ou déplacez le lieu de plus de 50 mètres, ses confirmations repartent de zéro : ce n'est plus le lieu que les autres ont confirmé.",
  positionTitle: 'Où se trouve le lieu ?',
  positionHint: "Déplacez la carte pour placer l'épingle sur l'entrée du lieu.",
  useMyPosition: 'Ma position',
  positionConfirm: 'Valider cette position',
  positionAdjust: 'Ajuster la position',
  positionLabel: 'Position',
  name: 'Nom du lieu',
  namePlaceholder: 'Ex. : Librairie Al-Andalus',
  category: 'Type de lieu',
  amenities: 'Sur place',
  notes: 'Accès et consignes',
  notesPlaceholder: 'Où prier exactement, à qui demander, à quels moments…',
  hours: 'Horaires',
  hoursPlaceholder: 'Ex. : lun-sam 9 h-18 h',
  address: 'Adresse',
  addressPlaceholder: 'Numéro, rue, ville',
  ownerConsent: 'Le responsable est d’accord',
  ownerConsentHint:
    "Activez seulement si vous lui avez parlé et qu'il accepte que le lieu soit indiqué ici.",
  rulesAccept: "J'ai lu et j'accepte la charte de contribution",
  readRules: 'Lire la charte',
  mustAcceptRules: 'Acceptez la charte pour publier.',
  publicNotice: 'Ce lieu sera visible par tous les utilisateurs.',
  deviceNotice: 'Ce lieu restera sur votre téléphone.',
  mosqueHint:
    'Pensez aussi à ajouter cette mosquée sur OpenStreetMap : elle profitera à toutes les applications.',
  submit: 'Publier le lieu',
  submitDevice: 'Enregistrer le lieu',
  error_required: 'Ce champ est obligatoire.',
  error_too_short: 'Trop court.',
  error_too_long: 'Trop long.',
  error_invalid: 'Position invalide : déplacez la carte.',
  fixErrors: 'Corrigez les champs signalés.',
};

export const report = {
  title: 'Signaler ce lieu',
  intro:
    'Votre signalement est anonyme. Le lieu disparaît aussitôt de votre carte ; il est retiré pour tous après plusieurs signalements.',
  ownerIntro:
    "Si vous êtes responsable de ce lieu et ne souhaitez pas qu'il apparaisse, il est retiré de la carte dès votre demande.",
  reasonLabel: 'Motif',
  not_available: 'On ne peut plus y prier',
  closed: 'Le lieu a fermé',
  wrong_info: 'Informations inexactes',
  owner_refuses: 'Le responsable ne souhaite pas y figurer',
  unsafe: 'Lieu inadapté ou dangereux',
  spam: 'Contenu abusif ou hors sujet',
  other: 'Autre raison',
  comment: 'Précisions',
  commentPlaceholder: 'Ce que vous avez constaté',
  submit: 'Envoyer le signalement',
  ownerLimit:
    "Vous avez déjà demandé le retrait de plusieurs lieux avec cette application. Pour d'autres lieux, contactez-nous (voir Réglages › Confidentialité et sources).",
  done: 'Signalement envoyé. Merci.',
  doneTitle: 'Signalement envoyé',
  doneBody: "Merci. Ce lieu n'apparaît plus sur votre carte.",
  deviceOnly:
    'Ce lieu est enregistré sur votre téléphone uniquement : vous pouvez le modifier ou le supprimer.',
};

export const search = {
  title: 'Choisir une ville',
  placeholder: 'Ville, quartier ou adresse',
  hint: 'Tapez au moins 3 lettres.',
  noResults: 'Aucun résultat.',
  noResultsHint: "Vérifiez l'orthographe, ou essayez une ville voisine.",
  clear: 'Effacer',
  error: 'Recherche indisponible. Vérifiez votre connexion.',
  useMyPosition: 'Utiliser la position du téléphone',
  attribution: 'Recherche : Photon (komoot) · données © OpenStreetMap',
};

export const myPlaces = {
  title: 'Mes lieux',
  empty: "Vous n'avez encore ajouté aucun lieu",
  emptyHint: 'Les lieux que vous ajoutez apparaissent ici.',
};

export const onboarding = {
  title: 'Trouvez où prier, près de vous',
  subtitle: 'Lieux de prière, horaires et qibla.',
  point1Title: 'Des lieux hors mosquée',
  point1Body:
    "Commerces, restaurants, salles de recueillement : des endroits où l'on vous accueille pour prier, indiqués par la communauté.",
  point2Title: 'À temps',
  point2Body:
    "L'application indique les lieux que vous pouvez rejoindre à pied avant la fin de la prière en cours.",
  point3Title: "Votre vie privée d'abord",
  point3Body:
    'Aucun compte, aucune publicité, aucun outil de pistage. Vos coordonnées ne sont jamais envoyées : seule la zone de carte affichée est demandée aux serveurs.',
  start: 'Utiliser ma position',
  later: 'Choisir une ville',
  skip: 'Plus tard',
};

export const reading = {
  /** Under the charter and the privacy page. */
  updated: 'Dernière mise à jour : {date}',
};
