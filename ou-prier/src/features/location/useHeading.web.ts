import { useCallback, useEffect, useState } from 'react';

import type { HeadingState } from './useHeading';

/**
 * Compass heading in a browser.
 *
 * - iOS Safari exposes `webkitCompassHeading` (already clockwise from north) but only after
 *   `DeviceOrientationEvent.requestPermission()` is called from a tap.
 * - Chrome on Android fires `deviceorientationabsolute` where `alpha` grows counter-clockwise.
 * - Desktop browsers have no compass: `supported` stays true until we know, and the screen
 *   simply shows the bearing as a number when no reading ever arrives.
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

export function useHeading(enabled: boolean): HeadingState {
  const hasApi = typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  const permissionApi = hasApi
    ? (window.DeviceOrientationEvent as unknown as PermissionCapable)
    : null;
  const mustAsk = typeof permissionApi?.requestPermission === 'function';

  const [heading, setHeading] = useState<number | null>(null);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [allowed, setAllowed] = useState(!mustAsk);

  useEffect(() => {
    if (!enabled || !hasApi || !allowed) return;

    const onOrientation = (event: Event) => {
      const compassEvent = event as CompassEvent;
      const value = readHeading(compassEvent);
      if (value == null) return;
      setHeading(value);
      // Safari reports an error in degrees; map it onto the 0-3 scale used on native.
      const error = compassEvent.webkitCompassAccuracy;
      if (typeof error === 'number' && error >= 0) {
        setAccuracy(error < 20 ? 3 : error < 35 ? 2 : error < 50 ? 1 : 0);
      }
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
    heading,
    isTrueNorth: false,
    accuracy,
    supported: hasApi,
    needsPermission: hasApi && mustAsk && !allowed,
    requestPermission,
  };
}
