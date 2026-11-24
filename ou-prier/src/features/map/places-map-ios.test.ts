/* eslint-disable @typescript-eslint/no-require-imports -- each test needs fresh copies of the modules (jest.isolateModules) */
import { Platform } from 'react-native';

/**
 * Jest runs as iOS, so `@/features/map` resolves `PlacesMap.ios.tsx` here, with
 * react-native-maps' native module absent — like an app binary without it.
 *
 * react-native-webview (the Leaflet engine) also asks for its native module when imported,
 * which Jest does not have (the app always has it): it is replaced by an empty component.
 */
jest.mock('react-native-webview', () => ({
  __esModule: true,
  WebView: function WebView() {
    return null;
  },
  default: function WebView() {
    return null;
  },
}));

/** Inside `isolateModules`: makes the fresh copy of React Native report the maps module. */
function pretendNativeModule() {
  const { TurboModuleRegistry: registry } =
    require('react-native') as typeof import('react-native');
  jest
    .spyOn(registry, 'get')
    .mockImplementation((name: string) => (name === 'RNMapsAirModule' ? {} : null) as never);
}

describe('the iPhone map entry', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('can be imported without the native module, and is the iOS component', () => {
    expect(Platform.OS).toBe('ios');
    jest.isolateModules(() => {
      const map = require('@/features/map') as typeof import('@/features/map');
      const ios = require('./PlacesMap.ios') as typeof import('./PlacesMap.ios');
      expect(typeof map.PlacesMap).toBe('function');
      expect(map.PlacesMap).toBe(ios.PlacesMap);
    });
  });

  it('chooses Leaflet when the native module is absent, without recording a failure', () => {
    jest.isolateModules(() => {
      const { resolveIosEngine } = require('./PlacesMap.ios') as typeof import('./PlacesMap.ios');
      const { nativeMapsAvailable } = require('./apple-native') as typeof import('./apple-native');
      const { engineFailure } = require('./engine') as typeof import('./engine');
      expect(nativeMapsAvailable()).toBe(false);
      expect(resolveIosEngine('system', false)).toBe('leaflet');
      expect(resolveIosEngine('osm', false)).toBe('leaflet');
      expect(engineFailure.failed).toBe(false);
    });
  });

  it('falls back to Leaflet, once and for the session, when the library cannot be loaded', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.isolateModules(() => {
      // The module claims to be there, but the library throws when it is required.
      pretendNativeModule();
      jest.doMock('react-native-maps', () => {
        throw new Error('native component missing');
      });
      const { resolveIosEngine } = require('./PlacesMap.ios') as typeof import('./PlacesMap.ios');
      const { engineFailure } = require('./engine') as typeof import('./engine');
      expect(resolveIosEngine('system', false)).toBe('leaflet');
      expect(engineFailure.failed).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('require');
      // Later maps do not try again.
      expect(resolveIosEngine('system', engineFailure.failed)).toBe('leaflet');
      expect(warn).toHaveBeenCalledTimes(1);
    });
    jest.dontMock('react-native-maps');
  });

  it('would use Apple’s map when the module and the library are there', () => {
    jest.isolateModules(() => {
      pretendNativeModule();
      jest.doMock('react-native-maps', () => ({
        __esModule: true,
        default: function MapView() {
          return null;
        },
        Marker: function Marker() {
          return null;
        },
      }));
      const { resolveIosEngine } = require('./PlacesMap.ios') as typeof import('./PlacesMap.ios');
      expect(resolveIosEngine('system', false)).toBe('apple');
      expect(resolveIosEngine('osm', false)).toBe('leaflet');
      expect(resolveIosEngine('system', true)).toBe('leaflet');
    });
    jest.dontMock('react-native-maps');
  });
});
