import type { Messages } from '../../translate';

export const map: Messages['map'] = {
  locate: 'Centre on my position',
  add: 'Add a place',
  search: 'Search for a city or an address',
  groupAll: 'All',
  groupMosques: 'Mosques',
  groupOthers: 'Other places',
  sheet: 'List of places',
  sheetHint: 'Tap to change the height of the list.',
  sheetCollapsed: 'collapsed',
  sheetHalf: 'half height',
  sheetFull: 'full screen',
  filtersLabel: 'Filters',

  nearby_one: '{count} place',
  nearby_other: '{count} places',
  empty: 'No known place in this area',
  emptyHint: 'Move the map, or add the first place where one can pray here.',
  emptyFiltered: 'No place matches these filters',
  clearFilters: 'Clear filters',
  zoomIn: 'Zoom in to see places.',
  loading: 'Looking for places…',
  osmError: 'Mosques from OpenStreetMap could not be loaded.',
  osmPartial: 'Some of the mosques from OpenStreetMap could not be loaded.',
  osmStale: 'Mosques shown from a saved copy.',
  communityError: 'Shared places could not be loaded.',
  tilesError: 'The base map is not loading. Check your connection.',

  locationTitle: 'Find places around you',
  locationBody:
    'Your coordinates stay on your phone: they are used to centre the map and calculate distances. Only the map area on screen is requested from servers.',
  locationAllow: 'Use my position',
  locationChooseCity: 'Choose a city',
  locationDenied: 'Position access was refused. Allow it in your phone settings, or choose a city.',
  manualLocation: 'Around {label}',

  walk: '{duration} on foot',
  reachComfortable: 'Reachable in time',
  reachTight: 'Just in time',
  reachTooFar: 'Too far for {prayer}',
  unnamed: 'Unnamed',
  details: 'Details',
  placePage: 'Details',
  closePlace: 'Close the card',
  linkCopied: 'Link copied: {link}',
  osmCredit: 'Mosques: OpenStreetMap data, © its contributors, under the ODbL licence.',

  visitQuestion: 'Were you able to pray at "{name}"?',
  visitThanks: 'Thank you, your confirmation helps others.',
  visitNoted: 'Noted, thank you.',
  visitFailed: 'Your answer could not be saved. Try again when you are back online.',

  deviceModeTitle: 'Personal mode',
  deviceModeBody:
    'Places you add stay on this phone. Sharing between users is enabled by configuring the database (see the README file).',
};

export const place: Messages['place'] = {
  notFoundTitle: 'Place not found',
  notFoundBody: 'This place no longer exists or has been removed.',
  backToMap: 'Back to the map',
  directions: 'Directions',
  prayedHere: 'I prayed here',
  prayedHereDone: 'You prayed here',
  prayedHereHint: 'Tells others that this place is still valid.',
  share: 'Share',
  shareText: '{name} — a place to pray',
  report: 'Report',
  hide: 'Hide this place',
  hidden: 'Place hidden.',
  deleteTitle: 'Delete this place?',
  deleteBody: 'This cannot be undone.',
  access: 'Access and instructions',
  hours: 'Opening hours',
  address: 'Address',
  amenities: 'On site',
  info: 'Information',
  noDetails: 'No details yet.',
  qibla: 'Qibla: {bearing}',
  distanceLine: '{distance} · {duration} on foot',
  osmSource: 'Source: OpenStreetMap. Something wrong? You can fix it on openstreetmap.org.',
  viewOnOsm: 'View on OpenStreetMap',
  website: 'Website',
  ownerQuestion: 'Are you in charge of this place?',
  ownerAction: 'Ask for removal',
  etiquetteTitle: 'Good to know',
  etiquette:
    'Introduce yourself, ask before settling in, be brief and discreet, leave the place clean. A host who welcomes you is doing a favour: thank them.',
  mineNote: 'You added this place.',
  legalCaution:
    'Check local rules: in some countries or provinces (Québec among them), prayer in public institutions and public spaces is regulated by law.',
};

export const add: Messages['add'] = {
  titleNew: 'Add a place',
  titleEdit: 'Edit the place',
  editResetHint:
    'If you change the name or move the place by more than 50 metres, its confirmations start again from zero: it is no longer the place others confirmed.',
  positionTitle: 'Where is the place?',
  positionHint: 'Move the map to put the pin on the entrance.',
  useMyPosition: 'My position',
  positionConfirm: 'Confirm this position',
  positionAdjust: 'Adjust the position',
  positionLabel: 'Position',
  name: 'Name of the place',
  namePlaceholder: 'E.g. Al-Andalus Bookshop',
  category: 'Type of place',
  amenities: 'On site',
  notes: 'Access and instructions',
  notesPlaceholder: 'Where exactly to pray, whom to ask, at what times…',
  hours: 'Opening hours',
  hoursPlaceholder: 'E.g. Mon-Sat 9am-6pm',
  address: 'Address',
  addressPlaceholder: 'Number, street, city',
  ownerConsent: 'The manager agrees',
  ownerConsentHint:
    'Turn on only if you spoke to them and they accept the place being listed here.',
  rulesAccept: 'I have read and accept the contribution rules',
  readRules: 'Read the rules',
  mustAcceptRules: 'Accept the rules to publish.',
  publicNotice: 'This place will be visible to all users.',
  deviceNotice: 'This place will stay on your phone.',
  mosqueHint: 'Consider adding this mosque to OpenStreetMap too: every app will benefit.',
  submit: 'Publish the place',
  submitDevice: 'Save the place',
  error_required: 'This field is required.',
  error_too_short: 'Too short.',
  error_too_long: 'Too long.',
  error_invalid: 'Invalid position: move the map.',
  fixErrors: 'Fix the highlighted fields.',
};

export const report: Messages['report'] = {
  title: 'Report this place',
  intro:
    'Your report is anonymous. The place disappears from your map at once; it is removed for everyone after several reports.',
  ownerIntro:
    'If you are in charge of this place and do not want it listed, it is removed from the map as soon as you ask.',
  reasonLabel: 'Reason',
  not_available: 'Praying there is no longer possible',
  closed: 'The place has closed',
  wrong_info: 'Inaccurate information',
  owner_refuses: 'The manager does not want it listed',
  unsafe: 'Unsuitable or unsafe place',
  spam: 'Abusive or unrelated content',
  other: 'Other reason',
  comment: 'Details',
  commentPlaceholder: 'What you observed',
  submit: 'Send the report',
  ownerLimit:
    'You have already asked for several places to be removed with this app. For other places, please contact us (see Settings › Privacy and sources).',
  done: 'Report sent. Thank you.',
  doneTitle: 'Report sent',
  doneBody: 'Thank you. This place no longer appears on your map.',
  deviceOnly: 'This place is saved on your phone only: you can edit or delete it.',
};

export const search: Messages['search'] = {
  title: 'Choose a city',
  placeholder: 'City, neighbourhood or address',
  hint: 'Type at least 3 letters.',
  noResults: 'No results.',
  noResultsHint: 'Check the spelling, or try a nearby town.',
  clear: 'Clear',
  error: 'Search unavailable. Check your connection.',
  useMyPosition: 'Use the phone position',
  attribution: 'Search: Photon (komoot) · data © OpenStreetMap',
};

export const myPlaces: Messages['myPlaces'] = {
  title: 'My places',
  empty: 'You have not added any place yet',
  emptyHint: 'Places you add appear here.',
};

export const onboarding: Messages['onboarding'] = {
  title: 'Find where to pray, near you',
  subtitle: 'Places to pray, prayer times and qibla.',
  point1Title: 'Places beyond mosques',
  point1Body:
    'Shops, restaurants, quiet rooms: places that welcome you to pray, listed by the community.',
  point2Title: 'In time',
  point2Body: 'The app shows which places you can walk to before the current prayer time ends.',
  point3Title: 'Your privacy first',
  point3Body:
    'No account, no advertising, no tracking tool. Your coordinates are never sent: only the map area on screen is requested from servers.',
  start: 'Use my position',
  later: 'Choose a city',
  skip: 'Later',
};

export const reading: Messages['reading'] = {
  updated: 'Last updated: {date}',
};
