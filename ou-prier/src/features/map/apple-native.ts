import { TurboModuleRegistry } from 'react-native';

import { engineFailure } from './engine';

/**
 * The only door to react-native-maps. Imported by the iPhone files only (`PlacesMap.ios.tsx`,
 * `AppleMap.tsx`), so the library never enters the Android and web bundles.
 *
 * react-native-maps calls `TurboModuleRegistry.getEnforcing('RNMapsAirModule')` when it is
 * first imported, which throws in an app binary without its native code (an older Expo Go, a
 * build without the pod, Jest). So: check with the non-throwing `get` first, and require the
 * library lazily, inside a try, only then.
 */

export type NativeMaps = typeof import('react-native-maps');

let checked: boolean | null = null;

/** True when this app binary contains react-native-maps' native module. */
export function nativeMapsAvailable(): boolean {
  if (checked === null) {
    try {
      checked = TurboModuleRegistry.get('RNMapsAirModule') != null;
    } catch {
      checked = false;
    }
  }
  return checked;
}

let loaded: NativeMaps | null = null;

/**
 * The library, or null when it cannot be used. A throwing import is recorded as a failure, so
 * the whole session uses the Leaflet map from then on.
 */
export function loadNativeMaps(): NativeMaps | null {
  if (loaded) return loaded;
  if (engineFailure.failed || !nativeMapsAvailable()) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const library = require('react-native-maps') as NativeMaps;
    if (typeof library?.default !== 'function' || typeof library.Marker !== 'function') {
      throw new Error('unexpected exports');
    }
    loaded = library;
    return library;
  } catch (error) {
    engineFailure.report('require', error);
    return null;
  }
}
