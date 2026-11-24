import { getCalendars, getLocales } from 'expo-localization';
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

import { defaultMethodForRegion, type CalcMethodId } from '@/features/prayer/methods';
import type { PrayerSettings } from '@/features/prayer/prayer-times';
import { defaultDistanceUnit, type DistanceUnit } from '@/i18n/format';
import { resolveLanguage, type Lang } from '@/i18n/translate';
import { setHapticsEnabled } from '@/lib/haptics';
import { readJson, writeJson } from '@/lib/storage';

import { DEFAULT_SETTINGS, sanitizeSettings, type Settings } from './settings';

const STORAGE_NAME = 'settings.v1';

/** Settings with every "system"/"auto" choice replaced by what it means on this device. */
export type ResolvedSettings = {
  lang: Lang;
  use24h: boolean;
  distanceUnit: DistanceUnit;
  calcMethod: CalcMethodId;
  /** ISO country code of the device, when known ("CA", "FR"...). */
  regionCode: string | null;
  prayer: PrayerSettings;
};

type SettingsContextValue = {
  settings: Settings;
  resolved: ResolvedSettings;
  /** False until the stored settings have been read; screens wait for it to avoid a flash. */
  ready: boolean;
  update: (patch: Partial<Settings>) => void;
  reset: () => void;
};

const SettingsContext = createContext<SettingsContextValue | null>(null);

function readDevice(): { languages: string[]; regionCode: string | null; uses24h: boolean } {
  try {
    const locales = getLocales();
    const calendar = getCalendars()[0];
    return {
      languages: locales.map((locale) => locale.languageTag),
      regionCode: locales[0]?.regionCode ?? null,
      uses24h: calendar?.uses24hourClock ?? true,
    };
  } catch {
    return { languages: [], regionCode: null, uses24h: true };
  }
}

export function resolveSettings(
  settings: Settings,
  device: { languages: string[]; regionCode: string | null; uses24h: boolean },
): ResolvedSettings {
  const lang =
    settings.language === 'system' ? resolveLanguage(device.languages) : settings.language;
  const calcMethod =
    settings.calcMethod === 'auto'
      ? defaultMethodForRegion(device.regionCode)
      : settings.calcMethod;
  return {
    lang,
    use24h: settings.timeFormat === 'system' ? device.uses24h : settings.timeFormat === '24h',
    distanceUnit:
      settings.distanceUnit === 'system'
        ? defaultDistanceUnit(device.regionCode)
        : settings.distanceUnit,
    calcMethod,
    regionCode: device.regionCode,
    prayer: {
      method: calcMethod,
      madhab: settings.madhab,
      highLatitudeRule: settings.highLatitudeRule,
    },
  };
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [ready, setReady] = useState(false);
  const [device] = useState(readDevice);
  // Changes made before the stored value arrives (rare) must not be overwritten by it.
  const touched = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void readJson<unknown>(STORAGE_NAME, null).then((stored) => {
      if (cancelled) return;
      if (!touched.current) setSettings(sanitizeSettings(stored));
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The haptics helpers are called from anywhere (handlers, worklets): mirror the setting there.
  useEffect(() => {
    setHapticsEnabled(settings.haptics);
  }, [settings.haptics]);

  const update = useCallback((patch: Partial<Settings>) => {
    touched.current = true;
    setSettings((previous) => {
      const next = sanitizeSettings({ ...previous, ...patch });
      void writeJson(STORAGE_NAME, next);
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    touched.current = true;
    setSettings({ ...DEFAULT_SETTINGS });
    void writeJson(STORAGE_NAME, DEFAULT_SETTINGS);
  }, []);

  const value = useMemo<SettingsContextValue>(
    () => ({ settings, resolved: resolveSettings(settings, device), ready, update, reset }),
    [settings, device, ready, update, reset],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings must be used inside <SettingsProvider>');
  return value;
}
