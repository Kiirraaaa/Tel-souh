import { isCalcMethodId, type CalcMethodId } from '@/features/prayer/methods';
import type { HighLatitudeSetting, MadhabSetting } from '@/features/prayer/prayer-times';
import { LANGUAGES, type Lang } from '@/i18n/translate';
import { isValidLatLng } from '@/lib/geo';

/** Everything the user can choose, plus a little app state that must survive a restart. */
export interface Settings {
  language: 'system' | Lang;
  theme: 'system' | 'light' | 'dark';
  calcMethod: 'auto' | CalcMethodId;
  madhab: MadhabSetting;
  highLatitudeRule: HighLatitudeSetting;
  timeFormat: 'system' | '24h' | '12h';
  distanceUnit: 'system' | 'km' | 'mi';
  /** Used for the walking-time estimates, in km/h. */
  walkingSpeedKmh: number;
  /** Light vibrations that confirm actions (iPhone and Android; never on the web). */
  haptics: boolean;
  /**
   * Which map to draw on iPhone: Apple's (`system`) or the OpenStreetMap one used on Android
   * and the web (`osm`). Elsewhere the OpenStreetMap map is always used.
   */
  mapEngine: 'system' | 'osm';
  /** The first-launch introduction has been seen. */
  onboardingDone: boolean;
  /** ISO date at which the user accepted the contribution rules, or null. */
  guidelinesAcceptedAt: string | null;
  /** A city chosen by hand, used instead of the device location when set. */
  manualLocation: ManualLocation | null;
  /** Places the user chose not to see any more ("hide this place"). */
  hiddenPlaceIds: string[];
  /** Set when the user asks for directions, to ask later whether they could pray there. */
  pendingVisit: PendingVisit | null;
  /** Where the map was last looking, so the app reopens there instantly (and from its cache). */
  lastView: MapView | null;
}

export type ManualLocation = {
  lat: number;
  lng: number;
  label: string;
  /** When it was chosen (ms): choosing the same city again is a new request to go there. */
  chosenAt?: number;
};
export type PendingVisit = { placeId: string; placeName: string; at: string };
export type MapView = { lat: number; lng: number; zoom: number };

export const DEFAULT_SETTINGS: Settings = {
  language: 'system',
  theme: 'system',
  calcMethod: 'auto',
  madhab: 'shafi',
  highLatitudeRule: 'auto',
  timeFormat: 'system',
  distanceUnit: 'system',
  walkingSpeedKmh: 4.8,
  haptics: true,
  mapEngine: 'system',
  onboardingDone: false,
  guidelinesAcceptedAt: null,
  manualLocation: null,
  hiddenPlaceIds: [],
  pendingVisit: null,
  lastView: null,
};

export const WALKING_SPEEDS = [3.5, 4.8, 6] as const;
const MAX_HIDDEN_PLACES = 500;

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Rebuilds a valid Settings object from whatever was stored. Stored data can be from an older
 * version of the app, hand-edited in a browser, or corrupted: every field is checked and
 * anything unexpected falls back to its default instead of crashing the app at startup.
 */
export function sanitizeSettings(raw: unknown): Settings {
  if (!isRecord(raw)) return { ...DEFAULT_SETTINGS };
  const d = DEFAULT_SETTINGS;

  let manualLocation: ManualLocation | null = null;
  if (isRecord(raw.manualLocation)) {
    const { lat, lng, label } = raw.manualLocation;
    if (isValidLatLng({ lat, lng }) && typeof label === 'string') {
      const { chosenAt } = raw.manualLocation;
      manualLocation = {
        lat: lat as number,
        lng: lng as number,
        label: label.slice(0, 120),
        ...(typeof chosenAt === 'number' && Number.isFinite(chosenAt) ? { chosenAt } : {}),
      };
    }
  }

  let pendingVisit: PendingVisit | null = null;
  if (isRecord(raw.pendingVisit)) {
    const { placeId, placeName, at } = raw.pendingVisit;
    if (
      typeof placeId === 'string' &&
      typeof placeName === 'string' &&
      typeof at === 'string' &&
      !Number.isNaN(Date.parse(at))
    ) {
      pendingVisit = { placeId, placeName: placeName.slice(0, 120), at };
    }
  }

  let lastView: MapView | null = null;
  if (isRecord(raw.lastView)) {
    const { lat, lng, zoom } = raw.lastView;
    if (isValidLatLng({ lat, lng }) && typeof zoom === 'number' && Number.isFinite(zoom)) {
      lastView = { lat: lat as number, lng: lng as number, zoom: Math.min(19, Math.max(3, zoom)) };
    }
  }

  const speed =
    typeof raw.walkingSpeedKmh === 'number' && Number.isFinite(raw.walkingSpeedKmh)
      ? Math.min(8, Math.max(2, raw.walkingSpeedKmh))
      : d.walkingSpeedKmh;

  return {
    language: oneOf(raw.language, ['system', ...LANGUAGES], d.language),
    theme: oneOf(raw.theme, ['system', 'light', 'dark'], d.theme),
    calcMethod:
      raw.calcMethod === 'auto' || isCalcMethodId(raw.calcMethod) ? raw.calcMethod : d.calcMethod,
    madhab: oneOf(raw.madhab, ['shafi', 'hanafi'], d.madhab),
    highLatitudeRule: oneOf(
      raw.highLatitudeRule,
      ['auto', 'middle', 'seventh', 'twilight'],
      d.highLatitudeRule,
    ),
    timeFormat: oneOf(raw.timeFormat, ['system', '24h', '12h'], d.timeFormat),
    distanceUnit: oneOf(raw.distanceUnit, ['system', 'km', 'mi'], d.distanceUnit),
    walkingSpeedKmh: speed,
    haptics: typeof raw.haptics === 'boolean' ? raw.haptics : d.haptics,
    mapEngine: oneOf(raw.mapEngine, ['system', 'osm'], d.mapEngine),
    onboardingDone: raw.onboardingDone === true,
    guidelinesAcceptedAt:
      typeof raw.guidelinesAcceptedAt === 'string' &&
      !Number.isNaN(Date.parse(raw.guidelinesAcceptedAt))
        ? raw.guidelinesAcceptedAt
        : null,
    manualLocation,
    hiddenPlaceIds: Array.isArray(raw.hiddenPlaceIds)
      ? raw.hiddenPlaceIds
          .filter((id): id is string => typeof id === 'string')
          .slice(-MAX_HIDDEN_PLACES)
      : [],
    pendingVisit,
    lastView,
  };
}
