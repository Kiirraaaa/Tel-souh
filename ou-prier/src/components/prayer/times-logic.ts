import type { PrayerName, PrayerStatus } from '@/features/prayer/prayer-times';

/** How a row of today's times is marked: the running prayer, the next one, or neither. */
export type TimeRowMark = 'now' | 'next' | null;

/** Two times this close are the same prayer time (they may come from separate computations). */
const SAME_TIME_MS = 60_000;

/**
 * The mark of one row of today's list. The running prayer wins ("en cours"); the next prayer
 * is marked only when its row is the very time it starts at — tomorrow's Fajr after Isha is not
 * today's Fajr row. Sunrise (`prayer` null) is never marked. A row gets one mark at most.
 */
export function timeRowMark(
  prayer: PrayerName | null,
  rowStart: Date,
  status: Pick<PrayerStatus, 'current' | 'next'>,
): TimeRowMark {
  if (prayer == null) return null;
  if (status.current?.name === prayer) return 'now';
  if (
    status.next.name === prayer &&
    Math.abs(status.next.start.getTime() - rowStart.getTime()) < SAME_TIME_MS
  ) {
    return 'next';
  }
  return null;
}
