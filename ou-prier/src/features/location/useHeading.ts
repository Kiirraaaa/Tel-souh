import * as Location from 'expo-location';
import { useEffect, useState } from 'react';

export type HeadingState = {
  /** Direction the top of the phone points to, in degrees clockwise from north, or null if unknown. */
  heading: number | null;
  /** True when the reading is relative to true north (the qibla bearing is a true bearing). */
  isTrueNorth: boolean;
  /** Compass calibration from 0 (unusable) to 3 (good), or null when the platform does not say. */
  accuracy: number | null;
  /** False when this device or browser has no usable compass. */
  supported: boolean;
  /** Web only: the browser needs a tap before it shares the compass (iOS Safari). */
  needsPermission: boolean;
  requestPermission: () => Promise<void>;
};

const noop = async () => {};

/**
 * Compass heading on iOS and Android. `enabled` lets a screen stop the sensor when it is not
 * visible. The web implementation lives in `useHeading.web.ts`.
 */
export function useHeading(enabled: boolean): HeadingState {
  const [state, setState] = useState<{
    heading: number | null;
    isTrueNorth: boolean;
    accuracy: number | null;
    supported: boolean;
  }>({
    heading: null,
    isTrueNorth: false,
    accuracy: null,
    supported: true,
  });

  useEffect(() => {
    if (!enabled) return;
    let subscription: Location.LocationSubscription | null = null;
    let cancelled = false;

    Location.watchHeadingAsync((reading) => {
      // trueHeading is -1 when the system cannot correct for magnetic declination
      // (no location fix yet): fall back to magnetic north, a few degrees off at most latitudes.
      const hasTrue = reading.trueHeading >= 0;
      const value = hasTrue ? reading.trueHeading : reading.magHeading;
      if (!Number.isFinite(value) || value < 0) return;
      setState({
        heading: value % 360,
        isTrueNorth: hasTrue,
        accuracy: reading.accuracy,
        supported: true,
      });
    })
      .then((sub) => {
        if (cancelled) sub.remove();
        else subscription = sub;
      })
      .catch(() => {
        if (!cancelled) setState((previous) => ({ ...previous, supported: false }));
      });

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [enabled]);

  return { ...state, needsPermission: false, requestPermission: noop };
}
