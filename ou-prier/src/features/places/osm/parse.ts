import { distanceMeters, isValidLatLng } from '@/lib/geo';

import { normalizeName } from '../logic';
import type { Amenity, PlaceCategory } from '../types';

/**
 * Turns raw Overpass elements into compact records. Everything coming from the network is
 * untrusted: each element is checked field by field and silently skipped when unusable.
 */

/** What is kept of an OpenStreetMap object — small on purpose, the device cache is limited. */
export type OsmRecord = {
  /** `node/123`, `way/456` or `relation/789`. */
  ref: string;
  lat: number;
  lng: number;
  category: Extract<PlaceCategory, 'mosque' | 'prayer_room' | 'multifaith'>;
  /** Default name, then names by language when they differ. Empty when the object is unnamed. */
  name: string;
  nameFr?: string;
  nameEn?: string;
  address?: string;
  hours?: string;
  website?: string;
  amenities?: Amenity[];
};

const MAX_TEXT = 160;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function tag(tags: Record<string, unknown>, key: string): string {
  const value = tags[key];
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, MAX_TEXT) : '';
}

/** Objects that exist on the map but where nobody can pray any more (or yet). */
function isOutOfUse(tags: Record<string, unknown>): boolean {
  const yes = (key: string) => tag(tags, key) === 'yes';
  if (yes('disused') || yes('abandoned') || yes('ruins') || yes('demolished')) return true;
  if (['private', 'no'].includes(tag(tags, 'access'))) return true;
  return Object.keys(tags).some((key) =>
    /^(disused|abandoned|demolished|removed|razed|construction|proposed|was):/.test(key),
  );
}

function categoryOf(tags: Record<string, unknown>): OsmRecord['category'] {
  const religions = tag(tags, 'religion')
    .toLowerCase()
    .split(';')
    .map((part) => part.trim());
  // A room shared between faiths is a room, even when "muslim" is also listed.
  if (religions.includes('multifaith') || religions.length > 1) return 'multifaith';
  if (tag(tags, 'place_of_worship') === 'musalla' || tag(tags, 'indoor') === 'room')
    return 'prayer_room';
  return 'mosque';
}

function addressOf(tags: Record<string, unknown>): string {
  const street = [tag(tags, 'addr:housenumber'), tag(tags, 'addr:street')]
    .filter(Boolean)
    .join(' ');
  const city = tag(tags, 'addr:city');
  return [street, city].filter(Boolean).join(', ') || tag(tags, 'addr:full');
}

function websiteOf(tags: Record<string, unknown>): string {
  const raw = tag(tags, 'website') || tag(tags, 'contact:website');
  if (!raw) return '';
  const url = /^https?:\/\//i.test(raw)
    ? raw
    : /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(raw)
      ? `https://${raw}`
      : '';
  // Never keep javascript:, data: or anything that is not a plain web address.
  return /^https?:\/\/[^\s<>"']+$/i.test(url) ? url : '';
}

function toRecord(element: unknown): OsmRecord | null {
  if (!isRecord(element)) return null;
  const { type, id } = element;
  if (type !== 'node' && type !== 'way' && type !== 'relation') return null;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;

  const tags = isRecord(element.tags) ? element.tags : {};
  if (tag(tags, 'amenity') !== 'place_of_worship') return null;
  if (isOutOfUse(tags)) return null;

  const center = isRecord(element.center) ? element.center : null;
  const point = { lat: element.lat ?? center?.lat, lng: element.lon ?? center?.lon };
  if (!isValidLatLng(point)) return null;

  const name = tag(tags, 'name') || tag(tags, 'official_name') || tag(tags, 'alt_name');
  const nameFr = tag(tags, 'name:fr');
  const nameEn = tag(tags, 'name:en');
  const address = addressOf(tags);
  const hours = tag(tags, 'opening_hours');
  const website = websiteOf(tags);

  const record: OsmRecord = {
    ref: `${type}/${id}`,
    lat: point.lat,
    lng: point.lng,
    category: categoryOf(tags),
    name,
  };
  if (nameFr && nameFr !== name) record.nameFr = nameFr;
  if (nameEn && nameEn !== name) record.nameEn = nameEn;
  if (address) record.address = address;
  if (hours) record.hours = hours.slice(0, 120);
  if (website) record.website = website;
  // OpenStreetMap has no established tags for ablutions, mats or a women's space:
  // only what is reliably mapped is inferred.
  if (tag(tags, 'wheelchair') === 'yes') record.amenities = ['wheelchair'];
  return record;
}

const richness = (record: OsmRecord) =>
  Object.keys(record).length + (record.ref.startsWith('node/') ? 0 : 1);

/** The same mosque is sometimes mapped twice: as a point and as its building. */
function isSamePlace(a: OsmRecord, b: OsmRecord): boolean {
  const meters = distanceMeters(a, b);
  if (meters > 60) return false;
  const nameA = normalizeName(a.name);
  const nameB = normalizeName(b.name);
  if (nameA && nameB) return nameA === nameB;
  // An unnamed duplicate only counts when it sits right on top of the other.
  return meters <= 20;
}

/** Parses the `elements` array of an Overpass response. Never throws. */
export function parseOverpassElements(elements: unknown): OsmRecord[] {
  if (!Array.isArray(elements)) return [];
  const kept: OsmRecord[] = [];
  const seenRefs = new Set<string>();

  for (const element of elements) {
    const record = toRecord(element);
    if (!record || seenRefs.has(record.ref)) continue;
    seenRefs.add(record.ref);

    const twin = kept.findIndex((other) => isSamePlace(other, record));
    if (twin === -1) kept.push(record);
    else if (richness(record) > richness(kept[twin])) kept[twin] = record;
  }
  return kept;
}
