import type MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { SFSymbol } from 'expo-symbols';
import type { ComponentProps } from 'react';

type MciName = ComponentProps<typeof MaterialCommunityIcons>['name'];

/**
 * The SF Symbol drawn on iPhone for each MaterialCommunityIcons name the app uses
 * (`Icon.ios.tsx`). Android and the web keep MaterialCommunityIcons.
 *
 * Both sides are type-checked: a misspelt MaterialCommunityIcons name or SF Symbol does not
 * compile. `null` means "no SF Symbol says this": the MaterialCommunityIcons glyph is kept on
 * purpose (a mosque, a prayer rug). A name missing from the table falls back the same way —
 * `sf-symbols.test.ts` checks that every icon named in `src/` is listed.
 */
export const SF_SYMBOL_FOR = {
  // Navigation and chrome
  'map-outline': 'map',
  'clock-outline': 'clock',
  'cog-outline': 'gearshape',
  'chevron-right': 'chevron.right',
  'chevron-left': 'chevron.left',
  'chevron-down': 'chevron.down',
  'chevron-up': 'chevron.up',
  close: 'xmark',
  'close-circle': 'xmark.circle.fill',
  'dots-horizontal': 'ellipsis',
  'open-in-new': 'arrow.up.right.square',
  'share-variant': 'square.and.arrow.up',
  refresh: 'arrow.clockwise',
  magnify: 'magnifyingglass',
  plus: 'plus',
  check: 'checkmark',
  pencil: 'pencil',
  'delete-outline': 'trash',
  'filter-variant': 'line.3.horizontal.decrease',
  'tune-variant': 'slider.horizontal.3',
  'format-list-bulleted': 'list.bullet',
  'radiobox-blank': 'circle',
  'radiobox-marked': 'record.circle',
  // Status
  'check-circle': 'checkmark.circle.fill',
  'check-circle-outline': 'checkmark.circle',
  'information-outline': 'info.circle',
  'alert-circle-outline': 'exclamationmark.circle',
  'alert-outline': 'exclamationmark.triangle',
  'eye-off-outline': 'eye.slash',
  'lock-outline': 'lock',
  'shield-check-outline': 'checkmark.shield',
  'flag-outline': 'flag',
  'handshake-outline': 'hand.raised',
  vibrate: 'iphone.radiowaves.left.and.right',
  earth: 'globe.europe.africa',
  'email-outline': 'envelope',
  web: 'globe',
  translate: 'character.bubble',
  // Location and map
  'crosshairs-gps': 'location',
  'map-marker': 'mappin',
  'map-marker-outline': 'mappin.and.ellipse',
  'map-marker-plus-outline': 'plus.circle',
  directions: 'arrow.triangle.turn.up.right.diamond',
  walk: 'figure.walk',
  navigation: 'location.north.fill',
  'compass-outline': 'safari',
  // Prayer times
  'weather-night': 'moon.stars',
  'weather-sunset-up': 'sunrise',
  'weather-sunny': 'sun.max',
  'weather-sunset-down': 'sunset',
  'moon-waning-crescent': 'moon',
  // Place kinds
  mosque: null,
  'door-open': 'door.left.hand.open',
  'hands-pray': 'hands.and.sparkles',
  store: 'storefront',
  'silverware-fork-knife': 'fork.knife',
  shopping: 'bag',
  school: 'graduationcap',
  'hospital-building': 'cross.case',
  train: 'tram',
  library: 'books.vertical',
  'account-group': 'person.3',
  'office-building': 'building.2',
  tree: 'tree',
  // Amenities
  'account-question': 'person.fill.questionmark',
  'human-female': 'figure.stand.dress',
  water: 'drop',
  rug: null,
  'volume-off': 'speaker.slash',
  'wheelchair-accessibility': 'figure.roll',
  'cash-remove': 'banknote',
  'calendar-star': 'calendar',
  parking: 'parkingsign.circle',
} as const satisfies Partial<Record<MciName, SFSymbol | null>>;

export function sfSymbolFor(name: MciName): SFSymbol | null {
  return (SF_SYMBOL_FOR as Partial<Record<MciName, SFSymbol | null>>)[name] ?? null;
}
