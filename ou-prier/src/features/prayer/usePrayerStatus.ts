import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';

import { useLocation } from '@/features/location/LocationProvider';
import { useSettings } from '@/features/settings/SettingsProvider';

import { getPrayerStatus, minutesLeft, type PrayerStatus } from './prayer-times';

/** The current time, refreshed every `intervalMs` while the app is in the foreground. */
export function useNow(intervalMs: number): Date {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const tick = () => setNow(new Date());
    let timer: ReturnType<typeof setInterval> | null = setInterval(tick, intervalMs);
    const subscription = AppState.addEventListener('change', (state) => {
      if (timer) clearInterval(timer);
      timer = null;
      if (state === 'active') {
        tick();
        timer = setInterval(tick, intervalMs);
      }
    });
    return () => {
      if (timer) clearInterval(timer);
      subscription.remove();
    };
  }, [intervalMs]);

  return now;
}

export type LivePrayerStatus = {
  now: Date;
  /** Null when the position is unknown or times cannot be computed there. */
  status: PrayerStatus | null;
  /** Minutes before the running prayer window closes, or null when none is running. */
  minutesRemaining: number | null;
  hasPosition: boolean;
};

/** Prayer status for where the user is (or the city they chose), kept up to date. */
export function usePrayerStatus(intervalMs = 30_000): LivePrayerStatus {
  const { effective } = useLocation();
  const { resolved } = useSettings();
  const now = useNow(intervalMs);
  const lat = effective?.lat;
  const lng = effective?.lng;
  const { method, madhab, highLatitudeRule } = resolved.prayer;

  return useMemo(() => {
    const status =
      lat != null && lng != null
        ? getPrayerStatus({ lat, lng }, now, { method, madhab, highLatitudeRule })
        : null;
    return {
      now,
      status,
      minutesRemaining: minutesLeft(status, now),
      hasPosition: lat != null && lng != null,
    };
  }, [lat, lng, now, method, madhab, highLatitudeRule]);
}
