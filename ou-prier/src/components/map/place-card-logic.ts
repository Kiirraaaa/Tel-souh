import type { Place } from '@/features/places/types';

/** One line of details under the place card's actions, in the order Apple Maps shows them. */
export type PlaceCardRow = {
  kind: 'address' | 'hours' | 'notes';
  value: string;
};

const ORDER: PlaceCardRow['kind'][] = ['address', 'hours', 'notes'];

/**
 * What the place card on the map shows under its actions: the address, the opening hours and
 * the access notes, each only when the place has it (blank text counts as missing). Taken from
 * the place as it is: nothing is asked of a server. An empty list means no group at all.
 */
export function placeCardRows(place: Pick<Place, 'address' | 'hours' | 'notes'>): PlaceCardRow[] {
  const rows: PlaceCardRow[] = [];
  for (const kind of ORDER) {
    const value = place[kind]?.trim();
    if (value) rows.push({ kind, value });
  }
  return rows;
}
