import { useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

/**
 * Live system accessibility preferences that change how things look and move.
 *
 * One listener per preference for the whole app (not one per component); the value updates
 * while the app runs, unlike Reanimated's `useReducedMotion()`, which is read once at start.
 */
function createPreference(
  read: () => Promise<boolean>,
  event: 'reduceMotionChanged' | 'reduceTransparencyChanged',
  supported: boolean,
) {
  let value = false;
  let started = false;
  const listeners = new Set<() => void>();

  const set = (next: boolean) => {
    if (next === value) return;
    value = next;
    listeners.forEach((listener) => listener());
  };

  const start = () => {
    if (started || !supported) return;
    started = true;
    read()
      .then(set)
      .catch(() => undefined);
    try {
      AccessibilityInfo.addEventListener(event, set);
    } catch {
      // Not available on this platform: the preference stays off.
    }
  };

  return {
    subscribe(listener: () => void) {
      start();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => value,
  };
}

const reduceMotion = createPreference(
  () => AccessibilityInfo.isReduceMotionEnabled(),
  'reduceMotionChanged',
  true,
);

// Only iOS has the setting; the web and Android fall back to solid surfaces anyway.
const reduceTransparency = createPreference(
  () => AccessibilityInfo.isReduceTransparencyEnabled(),
  'reduceTransparencyChanged',
  Platform.OS === 'ios',
);

const off = () => false;

/** True when the user asked the system to reduce motion (iOS, Android, and browsers). */
export function useReduceMotion(): boolean {
  return useSyncExternalStore(reduceMotion.subscribe, reduceMotion.get, off);
}

/** True when the user asked iOS to reduce transparency: glass and blur become solid. */
export function useReduceTransparency(): boolean {
  return useSyncExternalStore(reduceTransparency.subscribe, reduceTransparency.get, off);
}
