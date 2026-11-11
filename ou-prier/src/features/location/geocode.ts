import { Platform } from 'react-native';

import { USER_AGENT } from '@/lib/config';
import { isValidLatLng, type LatLng } from '@/lib/geo';

/**
 * "Search a city or an address", answered by Photon (photon.komoot.io), a free geocoder built
 * on OpenStreetMap data that — unlike Nominatim — allows search-as-you-type.
 *
 * Being a good guest on a free service: callers debounce typing, queries need three characters,
 * a newer request aborts the previous one, and recent answers are kept in memory.
 *
 * Privacy: only the typed text is sent. The user's position is NOT sent as a search hint.
 */

export type GeocodeResult = LatLng & {
  /** Main line: "Montréal", "Rue Sainte-Catherine". */
  title: string;
  /** Secondary line: "Québec, Canada". */
  subtitle: string;
};

export const GEOCODE_MIN_CHARS = 3;
export const GEOCODE_DEBOUNCE_MS = 450;

const ENDPOINT = process.env.EXPO_PUBLIC_GEOCODER_URL?.trim() || 'https://photon.komoot.io/api/';
const TIMEOUT_MS = 8000;
const CACHE_SIZE = 40;

const cache = new Map<string, GeocodeResult[]>();

type PhotonFeature = {
  geometry?: { coordinates?: unknown };
  properties?: Record<string, unknown>;
};

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function toResult(feature: PhotonFeature): GeocodeResult | null {
  const coordinates = feature.geometry?.coordinates;
  if (!Array.isArray(coordinates)) return null;
  const point = { lat: coordinates[1], lng: coordinates[0] };
  if (!isValidLatLng(point)) return null;

  const p = feature.properties ?? {};
  const street = [str(p.housenumber), str(p.street)].filter(Boolean).join(' ');
  const title = str(p.name) || street || str(p.city);
  if (!title) return null;

  const parts = [street, str(p.city), str(p.state), str(p.country)].filter(
    (part, index, all) => part && part !== title && all.indexOf(part) === index,
  );
  return { ...point, title, subtitle: parts.join(', ') };
}

/** Thrown when the search could not be completed (offline, service down). Not thrown on abort. */
export class GeocodeError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('The place search is unavailable.', options);
    this.name = 'GeocodeError';
  }
}

/**
 * Resolves with up to six matches, or an empty list when the query is too short.
 * Rejects with `GeocodeError` on failure; resolves with `null` if `signal` aborted the search.
 */
export async function searchLocations(
  query: string,
  options: { lang: 'fr' | 'en'; signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<GeocodeResult[] | null> {
  const text = query.trim().replace(/\s+/g, ' ');
  if (text.length < GEOCODE_MIN_CHARS) return [];

  const key = `${options.lang}|${text.toLowerCase()}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const url = `${ENDPOINT}${ENDPOINT.includes('?') ? '&' : '?'}q=${encodeURIComponent(text)}&lang=${options.lang}&limit=6`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort);

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    // Browsers forbid setting User-Agent (and identify the app by its origin instead).
    if (Platform.OS !== 'web') headers['User-Agent'] = USER_AGENT;

    const response = await (options.fetchImpl ?? fetch)(url, {
      headers,
      signal: controller.signal,
    });
    if (!response.ok) throw new GeocodeError();
    const body: unknown = await response.json();
    const features =
      typeof body === 'object' &&
      body !== null &&
      Array.isArray((body as { features?: unknown }).features)
        ? (body as { features: PhotonFeature[] }).features
        : [];

    const seen = new Set<string>();
    const results = features
      .map(toResult)
      .filter((result): result is GeocodeResult => result !== null)
      .filter((result) => {
        const id = `${result.title}|${result.subtitle}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });

    if (cache.size >= CACHE_SIZE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, results);
    return results;
  } catch (error) {
    if (options.signal?.aborted) return null;
    throw error instanceof GeocodeError ? error : new GeocodeError({ cause: error });
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

/** Test helper: forget cached answers. */
export function clearGeocodeCache(): void {
  cache.clear();
}
