import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';

/**
 * One reading of the compass: where the top of the phone points, in degrees clockwise from
 * north, and the calibration from 0 (unusable) to 3 (good), or null when the platform does not
 * say.
 */
export type CompassSample = { heading: number; accuracy: number | null };

export type CompassControl = {
  /** False when this device or browser has no usable compass. */
  supported: boolean;
  /** Web only: the browser needs a tap before it shares the compass (iOS Safari). */
  needsPermission: boolean;
  requestPermission: () => Promise<void>;
};

const noop = async () => {};

/**
 * The compass on iOS and Android, for a dial that turns on the UI thread: every reading is
 * handed to `onSample` — which drives a shared value — instead of going through React state,
 * so a reading never re-renders the screen. `enabled` stops the sensor when the screen is not
 * visible. Readings follow `useHeading` (`src/features/location`): true north when the system
 * knows it, magnetic north otherwise. The web version lives in `useCompass.web.ts`.
 */
export function useCompass(
  enabled: boolean,
  onSample: (sample: CompassSample) => void,
): CompassControl {
  const [supported, setSupported] = useState(true);
  const handler = useRef(onSample);
  useEffect(() => {
    handler.current = onSample;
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
      handler.current({ heading: value % 360, accuracy: reading.accuracy });
    })
      .then((sub) => {
        if (cancelled) sub.remove();
        else subscription = sub;
      })
      .catch(() => {
        if (!cancelled) setSupported(false);
      });

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [enabled]);

  return { supported, needsPermission: false, requestPermission: noop };
}
