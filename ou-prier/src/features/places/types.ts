/**
 * The data model shared by every part of the app that deals with places:
 * the map, the list, the detail screen, the form and the three data sources
 * (OpenStreetMap, the shared community database, and this device's own storage).
 */

export type { Bounds, LatLng } from '@/lib/geo';

export const PLACE_CATEGORIES = [
  'mosque', // mosquée
  'prayer_room', // salle de prière, musalla
  'multifaith', // salle multiconfessionnelle, salle de recueillement
  'shop', // commerce, boutique
  'restaurant', // restaurant, café
  'mall', // centre commercial
  'education', // université, cégep, école
  'health', // hôpital, clinique
  'transport', // gare, aéroport, aire d'autoroute
  'library', // bibliothèque
  'community', // centre communautaire, association
  'workplace', // bureau, coworking
  'outdoor', // parc, espace extérieur calme
  'other',
] as const;
export type PlaceCategory = (typeof PLACE_CATEGORIES)[number];

export const AMENITIES = [
  'dedicated', // un espace est réservé à la prière
  'ask_staff', // sur demande : s'adresser au personnel avant
  'women_space', // espace pour les femmes
  'wudu', // ablutions possibles sur place
  'prayer_mats', // tapis disponibles
  'quiet', // endroit calme, à l'écart
  'wheelchair', // accessible en fauteuil roulant
  'no_purchase', // aucun achat nécessaire
  'jumuah', // prière du vendredi organisée
  'parking', // stationnement
] as const;
export type Amenity = (typeof AMENITIES)[number];

/**
 * Where a place comes from.
 * - `osm`: read-only, from OpenStreetMap (mosques and prayer rooms).
 * - `community`: the shared database (Supabase), visible to every user.
 * - `device`: saved on this phone only, when no shared database is configured.
 */
export type PlaceSource = 'osm' | 'community' | 'device';

export interface Place {
  /**
   * Unique across all sources. The prefix tells the source:
   * `osm:node/123`, `osm:way/456`, `c:<uuid>` (community), `d:<uuid>` (device).
   */
  id: string;
  source: PlaceSource;
  name: string;
  category: PlaceCategory;
  lat: number;
  lng: number;
  address: string | null;
  /** How to get in, where exactly to pray, what to ask — written by the contributor. */
  notes: string | null;
  /** Opening hours as free text ("lun-ven 9h-18h"). */
  hours: string | null;
  amenities: Amenity[];
  /** The contributor states that the owner or manager agreed to people praying here. */
  ownerConsent: boolean;
  /** Number of distinct people who tapped "I prayed here". Always 0 for OSM places. */
  confirmations: number;
  /** ISO date of the most recent confirmation, if any. */
  lastConfirmedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  /** Created by the current user: can be edited and deleted. */
  mine: boolean;
  confirmedByMe: boolean;
  reportedByMe: boolean;
  /**
   * Taken off the map after reports or by moderation. Such a place is only ever received by
   * its author (who can still correct or delete it); nobody else is sent it at all.
   */
  hidden: boolean;
  website: string | null;
  /** Link to the object on openstreetmap.org, for OSM places only. */
  osmUrl: string | null;
}

/** What the "add a place" form produces. */
export interface NewPlaceInput {
  name: string;
  category: PlaceCategory;
  lat: number;
  lng: number;
  address?: string | null;
  notes?: string | null;
  hours?: string | null;
  amenities: Amenity[];
  ownerConsent: boolean;
}

/** Length limits, enforced in the form AND by the database constraints. Keep both in sync. */
export const PLACE_LIMITS = {
  nameMin: 2,
  nameMax: 80,
  addressMax: 160,
  notesMax: 500,
  hoursMax: 120,
  reportCommentMax: 300,
  /** A community place is hidden from everyone once this many different people reported it. */
  reportsToHide: 3,
} as const;

export const REPORT_REASONS = [
  'not_available', // on ne peut plus y prier
  'closed', // le lieu a fermé
  'wrong_info', // informations inexactes
  'owner_refuses', // le responsable ne souhaite pas apparaître
  'unsafe', // lieu inadapté ou dangereux
  'spam', // contenu abusif ou hors sujet
  'other',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export type PlaceErrorCode =
  | 'network' // offline, timeout, server unreachable
  | 'not_found'
  | 'forbidden' // not the owner of the place
  | 'rate_limited' // too many contributions in a short time
  | 'invalid' // the input was rejected
  | 'duplicate' // the same place is already listed nearby
  | 'withdrawn' // a place was taken off the map at this spot at its host's request
  | 'unavailable' // the data source is not configured or temporarily down
  | 'unknown';

/** The only error type data sources are allowed to throw. Screens switch on `code`. */
export class PlaceError extends Error {
  readonly code: PlaceErrorCode;

  constructor(code: PlaceErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? code, options);
    this.name = 'PlaceError';
    this.code = code;
  }
}

export function isPlaceError(error: unknown): error is PlaceError {
  return error instanceof PlaceError;
}

export function isPlaceCategory(value: unknown): value is PlaceCategory {
  return typeof value === 'string' && (PLACE_CATEGORIES as readonly string[]).includes(value);
}

export function isAmenity(value: unknown): value is Amenity {
  return typeof value === 'string' && (AMENITIES as readonly string[]).includes(value);
}

export function sourceOfPlaceId(id: string): PlaceSource | null {
  if (id.startsWith('osm:')) return 'osm';
  if (id.startsWith('c:')) return 'community';
  if (id.startsWith('d:')) return 'device';
  return null;
}

export type PlaceInputField = 'name' | 'category' | 'location' | 'address' | 'notes' | 'hours';
export type PlaceInputIssue = 'required' | 'too_short' | 'too_long' | 'invalid';
export type PlaceInputErrors = Partial<Record<PlaceInputField, PlaceInputIssue>>;

/**
 * Characters that are invisible or that reorder the text around them (zero-width spaces and
 * joiners, direction marks and overrides, the byte-order mark, the soft hyphen). A name made
 * only of them would look blank, and an override can make a name read as another. The
 * database removes the same ones (private.strip_invisible).
 */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u00AD]/g;

const clean = (value: string | null | undefined) =>
  (value ?? '').replace(INVISIBLE, '').trim().replace(/\s+/g, ' ');

/** Trims text, collapses whitespace, empties become null, duplicate amenities are removed. */
export function normalizePlaceInput(input: NewPlaceInput): NewPlaceInput {
  return {
    name: clean(input.name),
    category: input.category,
    lat: input.lat,
    lng: input.lng,
    address: clean(input.address) || null,
    notes: (input.notes ?? '').replace(INVISIBLE, '').trim() || null,
    hours: clean(input.hours) || null,
    amenities: AMENITIES.filter((amenity) => input.amenities.includes(amenity)),
    ownerConsent: Boolean(input.ownerConsent),
  };
}

/** Returns an empty object when the (already normalized) input is acceptable. */
export function validatePlaceInput(input: NewPlaceInput): PlaceInputErrors {
  const errors: PlaceInputErrors = {};
  const name = clean(input.name);
  if (name.length === 0) errors.name = 'required';
  else if (name.length < PLACE_LIMITS.nameMin) errors.name = 'too_short';
  else if (name.length > PLACE_LIMITS.nameMax) errors.name = 'too_long';

  if (!isPlaceCategory(input.category)) errors.category = 'required';

  const validCoords =
    Number.isFinite(input.lat) &&
    Number.isFinite(input.lng) &&
    Math.abs(input.lat) <= 90 &&
    Math.abs(input.lng) <= 180 &&
    !(input.lat === 0 && input.lng === 0);
  if (!validCoords) errors.location = 'invalid';

  if (clean(input.address).length > PLACE_LIMITS.addressMax) errors.address = 'too_long';
  if ((input.notes ?? '').trim().length > PLACE_LIMITS.notesMax) errors.notes = 'too_long';
  if (clean(input.hours).length > PLACE_LIMITS.hoursMax) errors.hours = 'too_long';
  return errors;
}
