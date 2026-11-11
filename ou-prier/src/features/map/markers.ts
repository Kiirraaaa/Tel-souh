import type { Place } from '@/features/places/types';

import type { MapMarker, MapMarkerKind } from './types';

/** Which pin a place gets: the user's own places stand out, then the kind of place. */
export function markerKindForPlace(place: Pick<Place, 'mine' | 'category'>): MapMarkerKind {
  if (place.mine) return 'mine';
  if (place.category === 'mosque') return 'mosque';
  if (place.category === 'prayer_room' || place.category === 'multifaith') return 'prayer_room';
  return 'community';
}

export function placesToMarkers(places: readonly Place[]): MapMarker[] {
  return places.map((place) => {
    const marker: MapMarker = {
      id: place.id,
      lat: place.lat,
      lng: place.lng,
      kind: markerKindForPlace(place),
    };
    const label = place.name.trim();
    if (label) marker.label = label;
    return marker;
  });
}
