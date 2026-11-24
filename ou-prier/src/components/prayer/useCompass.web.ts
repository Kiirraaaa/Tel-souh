import { useCallback, useEffect, useRef, useState } from 'react';

import type { CompassControl, CompassSample } from './useCompass';

export type { CompassControl, CompassSample } from './useCompass';

/**
 * The compass in a browser, for a dial that turns without re-rendering (see `useCompass.ts`).
 * Same readings and permission flow as `useHeading.web.ts` (`src/features/location`):
 *
 * - iOS Safari exposes `webkitCompassHeading` (already clockwise from north) but only after
 *   `DeviceOrientationEvent.requestPermission()` is called from a tap.
 * - Chrome on Android fires `deviceorientationabsolute` where `alpha` grows counter-clockwise.
 * - Desktop browsers have no compass: no reading ever arrives and the dial stays still.
 */

type CompassEvent = DeviceOrientationEvent & {
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
};

type PermissionCapable = { requestPermission?: () => Promise<'granted' | 'denied' | 'default'> };

function readHeading(event: CompassEvent): number | null {
  if (
    typeof event.webkitCompassHeading === 'number' &&
    Number.isFinite(event.webkitCompassHeading)
  ) {
    return event.webkitCompassHeading;
  }
  if (event.absolute && typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
    return (360 - event.alpha) % 360;
  }
  return null;
}

/** Safari reports an error in degrees; map it onto the 0-3 scale used on phones. */
function readAccuracy(event: CompassEvent): number | null {
  const error = event.webkitCompassAccuracy;
  if (typeof error !== 'number' || error < 0) return null;
  return error < 20 ? 3 : error < 35 ? 2 : error < 50 ? 1 : 0;
}

export function useCompass(
  enabled: boolean,
  onSample: (sample: CompassSample) => void,
): CompassControl {
  const hasApi = typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  const permissionApi = hasApi
    ? (window.DeviceOrientationEvent as unknown as PermissionCapable)
    : null;
  const mustAsk = typeof permissionApi?.requestPermission === 'function';
  const [allowed, setAllowed] = useState(!mustAsk);
  const handler = useRef(onSample);
  useEffect(() => {
    handler.current = onSample;
  });

  useEffect(() => {
    if (!enabled || !hasApi || !allowed) return;
    // The last accuracy reported: Safari does not send it with every event.
    let accuracy: number | null = null;
    const onOrientation = (event: Event) => {
      const compassEvent = event as CompassEvent;
      const heading = readHeading(compassEvent);
      if (heading == null) return;
      accuracy = readAccuracy(compassEvent) ?? accuracy;
      handler.current({ heading, accuracy });
    };
    window.addEventListener('deviceorientationabsolute', onOrientation, true);
    window.addEventListener('deviceorientation', onOrientation, true);
    return () => {
      window.removeEventListener('deviceorientationabsolute', onOrientation, true);
      window.removeEventListener('deviceorientation', onOrientation, true);
    };
  }, [enabled, hasApi, allowed]);

  const requestPermission = useCallback(async () => {
    if (!permissionApi?.requestPermission) return;
    try {
      setAllowed((await permissionApi.requestPermission()) === 'granted');
    } catch {
      setAllowed(false);
    }
  }, [permissionApi]);

  return {
    supported: hasApi,
    needsPermission: hasApi && mustAsk && !allowed,
    requestPermission,
  };
}
