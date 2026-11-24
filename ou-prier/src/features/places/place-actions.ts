import type { PendingVisit, Settings } from '@/features/settings/settings';
import { directionsUrl, openLink, shareText } from '@/lib/actions';
import { APP_URL } from '@/lib/config';

import { shareLinkFor } from './presentation';
import type { Place } from './types';

/**
 * "Itinéraire" and "Partager" for one place, shared by the place page and the place card on
 * the map so that both do exactly the same thing.
 */

/** What is remembered when the user asks for directions, to ask later whether they could pray. */
export function visitFor(place: Pick<Place, 'id'>, title: string, at: Date): PendingVisit {
  return { placeId: place.id, placeName: title, at: at.toISOString() };
}

/**
 * Remembers the visit (for the "were you able to pray there?" question) and hands the
 * destination to the phone's maps app.
 */
export function openDirections(
  place: Place,
  title: string,
  update: (patch: Partial<Settings>) => void,
): void {
  update({ pendingVisit: visitFor(place, title, new Date()) });
  void openLink(directionsUrl(place));
}

/** The text shared for a place: one line saying what it is, then the link. */
export function shareContent(
  place: Pick<Place, 'id' | 'source' | 'hidden' | 'lat' | 'lng'>,
  line: string,
  appUrl: string,
): { message: string; link: string } {
  const link = shareLinkFor(place, appUrl);
  return { message: `${line}\n${link}`, link };
}

/**
 * Opens the system share sheet with the place's link (`line` is the translated
 * "{name} — un lieu où prier"). Resolves with the link when it was copied instead (browsers
 * without a share sheet), so that the screen can show it; otherwise with null.
 */
export async function sharePlace(place: Place, line: string): Promise<string | null> {
  const { message, link } = shareContent(place, line, APP_URL);
  const outcome = await shareText(message);
  return outcome === 'copied' ? link : null;
}
