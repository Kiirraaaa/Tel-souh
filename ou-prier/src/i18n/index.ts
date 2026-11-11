import { useMemo } from 'react';

import { useSettings } from '@/features/settings/SettingsProvider';
import { compassPoint } from '@/lib/geo';

import {
  formatClock,
  formatCountdown,
  formatDistance,
  formatDuration,
  relativeAge,
} from './format';
import { translate, type Lang, type TKey, type TParams } from './translate';

export type { Lang, TKey, TParams } from './translate';

export type I18n = {
  lang: Lang;
  t: (key: TKey, params?: TParams) => string;
  /** "13:05" or "1:05 PM" according to the user's preference. */
  clock: (date: Date) => string;
  /** "350 m", "1,2 km" — in the user's unit. */
  distance: (meters: number) => string;
  /** "8 min", "1 h 05". */
  duration: (minutes: number) => string;
  /** "05:09", "1:05:09". */
  countdown: (seconds: number) => string;
  /** "aujourd'hui", "il y a 3 jours"... or null for an invalid date. */
  ago: (iso: string | null | undefined, now?: Date) => string | null;
  /** "58° NE" — a bearing with its compass point in the user's language. */
  bearing: (degrees: number) => string;
};

/** Translation and formatting bound to the user's language and preferences. */
export function useI18n(): I18n {
  const { resolved } = useSettings();
  const { lang, use24h, distanceUnit } = resolved;

  return useMemo<I18n>(() => {
    const t = (key: TKey, params?: TParams) => translate(lang, key, params);
    return {
      lang,
      t,
      clock: (date) => formatClock(date, use24h),
      distance: (meters) => formatDistance(meters, distanceUnit, lang),
      duration: formatDuration,
      countdown: formatCountdown,
      ago: (iso, now) => {
        if (!iso) return null;
        const age = relativeAge(iso, now);
        if (!age) return null;
        if (age.unit === 'today') return t('time.today');
        return t(`time.${age.unit}Ago`, { count: age.count });
      },
      bearing: (degrees) => `${Math.round(degrees)}° ${t(`compass.${compassPoint(degrees)}`)}`,
    };
  }, [lang, use24h, distanceUnit]);
}
