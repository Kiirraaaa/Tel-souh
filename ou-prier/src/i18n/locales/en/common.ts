import type { Messages } from '../../translate';

export const common: Messages['common'] = {
  appName: 'Où Prier',
  ok: 'OK',
  yes: 'Yes',
  no: 'No',
  cancel: 'Cancel',
  close: 'Close',
  save: 'Save',
  delete: 'Delete',
  edit: 'Edit',
  retry: 'Retry',
  back: 'Back',
  optional: 'optional',
  loading: 'Loading…',
};

export const tabs: Messages['tabs'] = {
  map: 'Map',
  prayers: 'Prayers',
  settings: 'Settings',
};

export const time: Messages['time'] = {
  today: 'today',
  daysAgo_one: '{count} day ago',
  daysAgo_other: '{count} days ago',
  weeksAgo_one: '{count} week ago',
  weeksAgo_other: '{count} weeks ago',
  monthsAgo_one: '{count} month ago',
  monthsAgo_other: '{count} months ago',
  yearsAgo_one: '{count} year ago',
  yearsAgo_other: '{count} years ago',
};

export const compass: Messages['compass'] = {
  N: 'N',
  NE: 'NE',
  E: 'E',
  SE: 'SE',
  S: 'S',
  SW: 'SW',
  W: 'W',
  NW: 'NW',
};

export const errors: Messages['errors'] = {
  network: 'No connection. Check your network and try again.',
  rate_limited: 'You have contributed a lot today. Please try again tomorrow.',
  forbidden: 'This action is not allowed.',
  not_found: 'This place no longer exists.',
  invalid: 'Some of the information is not valid.',
  duplicate: 'This place already seems to be on the map, very close by.',
  withdrawn:
    'A place was taken off the map at this spot at the request of the person in charge. It cannot be added there again.',
  unavailable: 'The service is temporarily unavailable. Please try again later.',
  unknown: 'Something went wrong. Please try again.',
};

export const category: Messages['category'] = {
  mosque: 'Mosque',
  prayer_room: 'Prayer room',
  multifaith: 'Multi-faith room',
  shop: 'Shop',
  restaurant: 'Restaurant or café',
  mall: 'Shopping centre',
  education: 'University or school',
  health: 'Hospital or clinic',
  transport: 'Station or airport',
  library: 'Library',
  community: 'Community centre',
  workplace: 'Office or coworking',
  outdoor: 'Outdoors',
  other: 'Other place',
};

export const amenity: Messages['amenity'] = {
  dedicated: 'Dedicated space',
  ask_staff: 'On request',
  women_space: "Women's space",
  wudu: 'Wudu possible',
  prayer_mats: 'Prayer mats',
  quiet: 'Quiet spot',
  wheelchair: 'Wheelchair accessible',
  no_purchase: 'No purchase needed',
  jumuah: "Jumu'ah",
  parking: 'Parking',
};

export const trust: Messages['trust'] = {
  reference: 'OpenStreetMap',
  personal: 'On this device',
  confirmed: 'Confirmed',
  new: 'New · unverified',
  stale: 'Needs checking',
  hidden: 'Hidden',
  hiddenHint:
    'This place was hidden after reports: other people no longer see it. You can correct or delete it; it will only reappear once moderation has reviewed it.',
  ownerConsent: 'Manager agreed',
  confirmations_one: '{count} person prayed here',
  confirmations_other: '{count} people prayed here',
  lastConfirmed: 'last confirmed {ago}',
  staleHint: 'No recent confirmation: check on site before going out of your way.',
  newHint: 'Nobody else has confirmed this place yet.',
};
