import type { LatLng } from '@/lib/geo';

/**
 * Where the map opens when the position is unknown (permission not granted yet and no city
 * chosen): the largest French-speaking city of the device's country, or Montréal.
 */
const CITY_BY_REGION: Record<string, LatLng & { label: string }> = {
  CA: { lat: 45.5019, lng: -73.5674, label: 'Montréal' },
  FR: { lat: 48.8566, lng: 2.3522, label: 'Paris' },
  BE: { lat: 50.8503, lng: 4.3517, label: 'Bruxelles' },
  CH: { lat: 46.2044, lng: 6.1432, label: 'Genève' },
  LU: { lat: 49.6116, lng: 6.1319, label: 'Luxembourg' },
  MA: { lat: 33.5731, lng: -7.5898, label: 'Casablanca' },
  DZ: { lat: 36.7538, lng: 3.0588, label: 'Alger' },
  TN: { lat: 36.8065, lng: 10.1815, label: 'Tunis' },
  SN: { lat: 14.7167, lng: -17.4677, label: 'Dakar' },
  GB: { lat: 51.5072, lng: -0.1276, label: 'London' },
  US: { lat: 40.7128, lng: -74.006, label: 'New York' },
};

export const FALLBACK_CITY = CITY_BY_REGION.CA;

export function defaultCenterForRegion(
  regionCode: string | null | undefined,
): LatLng & { label: string } {
  return (regionCode && CITY_BY_REGION[regionCode.toUpperCase()]) || FALLBACK_CITY;
}
