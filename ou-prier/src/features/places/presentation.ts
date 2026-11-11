import type { IconName } from '@/components/ui';
import type { TKey } from '@/i18n';
import { publicMapUrl } from '@/lib/actions';
import type { ThemeColors } from '@/theme';

import type { TrustLevel } from './logic';
import type { Amenity, Place, PlaceCategory } from './types';

/** How places are shown: icons, colours and labels. Kept apart from the data logic. */

export const CATEGORY_ICONS: Record<PlaceCategory, IconName> = {
  mosque: 'mosque',
  prayer_room: 'door-open',
  multifaith: 'hands-pray',
  shop: 'store',
  restaurant: 'silverware-fork-knife',
  mall: 'shopping',
  education: 'school',
  health: 'hospital-building',
  transport: 'train',
  library: 'library',
  community: 'account-group',
  workplace: 'office-building',
  outdoor: 'tree',
  other: 'map-marker',
};

export const AMENITY_ICONS: Record<Amenity, IconName> = {
  dedicated: 'door-open',
  ask_staff: 'account-question',
  women_space: 'human-female',
  wudu: 'water',
  prayer_mats: 'rug',
  quiet: 'volume-off',
  wheelchair: 'wheelchair-accessibility',
  no_purchase: 'cash-remove',
  jumuah: 'calendar-star',
  parking: 'parking',
};

/** The same colour families as the pins on the map. */
export function placeColor(place: Pick<Place, 'mine' | 'category'>): keyof ThemeColors {
  if (place.mine) return 'markerMine';
  if (place.category === 'mosque') return 'markerMosque';
  if (place.category === 'prayer_room' || place.category === 'multifaith')
    return 'markerPrayerRoom';
  return 'markerCommunity';
}

export const TRUST_TONES: Record<
  TrustLevel,
  'neutral' | 'primary' | 'success' | 'warning' | 'accent'
> = {
  reference: 'neutral',
  personal: 'primary',
  confirmed: 'success',
  new: 'accent',
  stale: 'warning',
  hidden: 'warning',
};

export const TRUST_ICONS: Record<TrustLevel, IconName> = {
  reference: 'earth',
  personal: 'lock-outline',
  confirmed: 'check-circle-outline',
  new: 'information-outline',
  stale: 'alert-circle-outline',
  hidden: 'eye-off-outline',
};

/**
 * The link sent when a place is shared. Only a place of the shared database can be opened in
 * the app by someone else: a mosque from OpenStreetMap is looked up in the cache of the
 * device, and a personal place exists on one phone only. Those get a link to a public map.
 */
export function shareLinkFor(
  place: Pick<Place, 'id' | 'source' | 'hidden' | 'lat' | 'lng'>,
  appUrl: string,
): string {
  return appUrl && place.source === 'community' && !place.hidden
    ? `${appUrl}/place/${encodeURIComponent(place.id)}`
    : publicMapUrl(place);
}

export const categoryKey = (category: PlaceCategory): TKey => `category.${category}`;
export const amenityKey = (amenity: Amenity): TKey => `amenity.${amenity}`;
export const trustKey = (level: TrustLevel): TKey => `trust.${level}`;

/** OpenStreetMap objects can be unnamed: fall back to what the place is. */
export function placeTitle(
  place: Pick<Place, 'name' | 'category'>,
  t: (key: TKey) => string,
): string {
  return place.name.trim() || t(categoryKey(place.category));
}

/** Categories where local law may restrict prayer: the screens show a reminder. */
export function needsLegalCaution(category: PlaceCategory): boolean {
  return (
    category === 'education' ||
    category === 'outdoor' ||
    category === 'library' ||
    category === 'transport'
  );
}
