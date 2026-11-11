import { distanceMeters, walkingMinutes, type LatLng } from '@/lib/geo';

import { sourceOfPlaceId, type Amenity, type Place } from './types';

/**
 * Pure functions that turn raw places from the different sources into what the screens show:
 * de-duplicated, filtered, sorted by distance, with a trust level.
 */

/* ------------------------------------------------------------------------------------------ */
/* Trust                                                                                       */
/* ------------------------------------------------------------------------------------------ */

/**
 * - `reference`: from OpenStreetMap (mosques and prayer rooms mapped by the OSM community).
 * - `personal`: saved on this device only.
 * - `confirmed`: several people prayed there recently.
 * - `new`: published but not yet confirmed by others.
 * - `stale`: nobody confirmed it for a long time — check before going.
 * - `hidden`: taken off the map after reports; only its author still sees it.
 */
export type TrustLevel = 'reference' | 'personal' | 'confirmed' | 'new' | 'stale' | 'hidden';

export const CONFIRMATIONS_TO_TRUST = 2;
export const STALE_AFTER_DAYS = 180;

const DAY_MS = 86_400_000;

export function trustLevel(place: Place, now: Date = new Date()): TrustLevel {
  if (place.source === 'osm') return 'reference';
  if (place.source === 'device') return 'personal';
  if (place.hidden) return 'hidden';

  const lastSignal = Date.parse(place.lastConfirmedAt ?? place.updatedAt ?? place.createdAt ?? '');
  const isOld = !Number.isNaN(lastSignal) && now.getTime() - lastSignal > STALE_AFTER_DAYS * DAY_MS;
  if (isOld) return 'stale';
  return place.confirmations >= CONFIRMATIONS_TO_TRUST ? 'confirmed' : 'new';
}

/* ------------------------------------------------------------------------------------------ */
/* De-duplication between OpenStreetMap and contributed places                                 */
/* ------------------------------------------------------------------------------------------ */

const DUPLICATE_RADIUS_M = 35;

/** Lower-case, accents and punctuation removed, so "Mosquée Al-Rawdah" equals "mosquee al rawdah". */
export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ]+/g, ' ')
    .trim();
}

const WORSHIP = new Set(['mosque', 'prayer_room', 'multifaith']);

function describesSamePlace(osm: Place, contributed: Place): boolean {
  if (distanceMeters(osm, contributed) > DUPLICATE_RADIUS_M) return false;
  // Two places of worship at the same spot are the same building, whatever they are called.
  if (WORSHIP.has(osm.category) && WORSHIP.has(contributed.category)) return true;
  // Otherwise only the same name counts: "Al" is not "Mosquée Al-Rawdah".
  const a = normalizeName(osm.name);
  return a !== '' && a === normalizeName(contributed.name);
}

/**
 * Merges the read-only OpenStreetMap layer with contributed places.
 *
 * An OpenStreetMap entry is only left out when the person's OWN place describes the same
 * spot: they see their version, with the details they wrote. Someone else's contribution
 * never replaces it — anyone can publish a place next to a mosque, under any name, and must
 * not be able to make the real one disappear for everybody. Both are then shown.
 *
 * A place hidden by moderation is not listed, even for its author (who finds it under "my
 * places").
 */
export function mergePlaces(osmPlaces: readonly Place[], contributed: readonly Place[]): Place[] {
  const listed = contributed.filter((place) => !place.hidden);
  const own = listed.filter((place) => place.mine);
  const keptOsm = osmPlaces.filter((osm) => !own.some((place) => describesSamePlace(osm, place)));
  const seen = new Set<string>();
  return [...listed, ...keptOsm].filter((place) => {
    if (seen.has(place.id)) return false;
    seen.add(place.id);
    return true;
  });
}

/* ------------------------------------------------------------------------------------------ */
/* Filtering                                                                                   */
/* ------------------------------------------------------------------------------------------ */

/** `mosques`: mosques and prayer rooms; `others`: shops, restaurants, malls and so on. */
export type PlaceGroup = 'all' | 'mosques' | 'others';

export type PlaceFilter = {
  group: PlaceGroup;
  /** Every listed amenity must be present. */
  amenities: Amenity[];
};

export const NO_FILTER: PlaceFilter = { group: 'all', amenities: [] };

export function isFilterActive(filter: PlaceFilter): boolean {
  return filter.group !== 'all' || filter.amenities.length > 0;
}

export function filterPlaces(
  places: readonly Place[],
  filter: PlaceFilter,
  hiddenIds: readonly string[] = [],
): Place[] {
  const hidden = new Set(hiddenIds);
  return places.filter((place) => {
    if (hidden.has(place.id) || place.reportedByMe) return false;
    const isWorship = WORSHIP.has(place.category);
    if (filter.group === 'mosques' && !isWorship) return false;
    if (filter.group === 'others' && isWorship) return false;
    return filter.amenities.every((amenity) => place.amenities.includes(amenity));
  });
}

/* ------------------------------------------------------------------------------------------ */
/* Distance                                                                                    */
/* ------------------------------------------------------------------------------------------ */

export type PlaceWithDistance = {
  place: Place;
  /** Straight-line distance in metres, or null when the user's position is unknown. */
  meters: number | null;
  /** Estimated walking time in minutes, or null when the position is unknown. */
  walkMinutes: number | null;
};

/** Adds distance and walking time, nearest first. Without an origin the order is unchanged. */
export function withDistance(
  places: readonly Place[],
  origin: LatLng | null,
  walkingSpeedKmh: number,
): PlaceWithDistance[] {
  if (!origin) return places.map((place) => ({ place, meters: null, walkMinutes: null }));
  return places
    .map((place) => {
      const meters = distanceMeters(origin, place);
      return { place, meters, walkMinutes: walkingMinutes(meters, walkingSpeedKmh) };
    })
    .sort((a, b) => a.meters - b.meters);
}

/** Beyond this, walking is not a realistic way to get there before a prayer ends. */
export const MAX_WALK_MINUTES = 90;

/* ------------------------------------------------------------------------------------------ */
/* "Were you able to pray there?"                                                              */
/* ------------------------------------------------------------------------------------------ */

/**
 * What the answer leads to:
 * - `confirm`: record "I prayed here" (shared places, and the person's own on their phone);
 * - `report`: offer to report the place (only shared places can be reported);
 * - `none`: nothing to record — OpenStreetMap places carry no confirmations.
 */
export type VisitFollowUp = 'confirm' | 'report' | 'none';

export function visitFollowUp(placeId: string, prayed: boolean): VisitFollowUp {
  const source = sourceOfPlaceId(placeId);
  if (prayed) return source === 'community' || source === 'device' ? 'confirm' : 'none';
  return source === 'community' ? 'report' : 'none';
}
