import * as Location from 'expo-location';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';

import { useSettings } from '@/features/settings/SettingsProvider';
import { isValidLatLng, type LatLng } from '@/lib/geo';

/**
 * Where the user is.
 *
 * Privacy: the position is only ever held in memory on this device. It is used to centre the
 * map, sort places by distance and compute prayer times locally. It is never sent to a server;
 * the map and the place sources only receive the rectangle being looked at.
 */

export type LocationStatus =
  | 'checking' // reading the current permission at startup
  | 'prompt' // not asked yet: the UI shows a button explaining why
  | 'requesting'
  | 'granted'
  | 'denied'
  | 'unavailable'; // no location service on this device or browser

export type DevicePosition = LatLng & { accuracy: number | null; timestamp: number };

type LocationContextValue = {
  status: LocationStatus;
  /** The device position, when permission was granted and a fix arrived. */
  position: DevicePosition | null;
  /** The position the app works with: the city chosen by hand if any, else the device position. */
  effective: LatLng | null;
  source: 'manual' | 'device' | null;
  /** False when the system will not show the permission prompt again (the user must open settings). */
  canAskAgain: boolean;
  /** Asks for permission (showing the system prompt if needed). Resolves true when granted. */
  request: () => Promise<boolean>;
};

const LocationContext = createContext<LocationContextValue | null>(null);

const WATCH_OPTIONS: Location.LocationOptions = {
  accuracy: Location.Accuracy.Balanced,
  distanceInterval: 20,
  timeInterval: 10_000,
};

function toPosition(location: Location.LocationObject): DevicePosition | null {
  const point = { lat: location.coords.latitude, lng: location.coords.longitude };
  if (!isValidLatLng(point)) return null;
  return { ...point, accuracy: location.coords.accuracy ?? null, timestamp: location.timestamp };
}

export function LocationProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const [status, setStatus] = useState<LocationStatus>('checking');
  const [position, setPosition] = useState<DevicePosition | null>(null);
  const [canAskAgain, setCanAskAgain] = useState(true);
  const subscription = useRef<Location.LocationSubscription | null>(null);
  const starting = useRef(false);
  const mounted = useRef(true);

  const stopWatching = useCallback(() => {
    subscription.current?.remove();
    subscription.current = null;
  }, []);

  const startWatching = useCallback(async () => {
    if (subscription.current || starting.current) return;
    starting.current = true;
    try {
      // A recent fix, if the system has one, makes the first screen useful immediately.
      const last = await Location.getLastKnownPositionAsync({ maxAge: 10 * 60_000 }).catch(
        () => null,
      );
      const lastPosition = last ? toPosition(last) : null;
      if (lastPosition && mounted.current) setPosition((current) => current ?? lastPosition);

      const sub = await Location.watchPositionAsync(WATCH_OPTIONS, (location) => {
        const next = toPosition(location);
        if (next && mounted.current) setPosition(next);
      });
      if (mounted.current && AppState.currentState === 'active') subscription.current = sub;
      else sub.remove();
    } catch {
      if (mounted.current)
        setStatus((current) => (current === 'granted' ? 'unavailable' : current));
    } finally {
      starting.current = false;
    }
  }, []);

  // Startup: read the permission without prompting. Asking out of the blue gets refused.
  useEffect(() => {
    mounted.current = true;
    void (async () => {
      try {
        const enabled = await Location.hasServicesEnabledAsync();
        if (!enabled) {
          if (mounted.current) setStatus('unavailable');
          return;
        }
        const permission = await Location.getForegroundPermissionsAsync();
        if (!mounted.current) return;
        setCanAskAgain(permission.canAskAgain);
        if (permission.granted) {
          setStatus('granted');
          void startWatching();
        } else {
          setStatus(permission.status === Location.PermissionStatus.DENIED ? 'denied' : 'prompt');
        }
      } catch {
        // Some browsers cannot report the permission state: let the user try.
        if (mounted.current) setStatus('prompt');
      }
    })();
    return () => {
      mounted.current = false;
      stopWatching();
    };
  }, [startWatching, stopWatching]);

  // Only follow the position while the app is in the foreground.
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        if (status === 'granted') void startWatching();
      } else {
        stopWatching();
      }
    });
    return () => listener.remove();
  }, [status, startWatching, stopWatching]);

  const request = useCallback(async () => {
    setStatus('requesting');
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!mounted.current) return false;
      setCanAskAgain(permission.canAskAgain);
      // On the web a failed first fix is reported as status "granted" with granted=false.
      const allowed = permission.granted || permission.status === Location.PermissionStatus.GRANTED;
      if (!allowed) {
        setStatus('denied');
        return false;
      }
      setStatus('granted');
      await startWatching();
      return true;
    } catch {
      if (mounted.current) setStatus('unavailable');
      return false;
    }
  }, [startWatching]);

  const manual = settings.manualLocation;
  const value = useMemo<LocationContextValue>(() => {
    const effective: LatLng | null = manual
      ? { lat: manual.lat, lng: manual.lng }
      : position
        ? { lat: position.lat, lng: position.lng }
        : null;
    return {
      status,
      position,
      effective,
      source: manual ? 'manual' : position ? 'device' : null,
      canAskAgain,
      request,
    };
  }, [status, position, manual, canAskAgain, request]);

  return <LocationContext.Provider value={value}>{children}</LocationContext.Provider>;
}

export function useLocation(): LocationContextValue {
  const value = useContext(LocationContext);
  if (!value) throw new Error('useLocation must be used inside <LocationProvider>');
  return value;
}
