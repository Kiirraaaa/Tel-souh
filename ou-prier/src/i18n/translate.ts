import { en } from './locales/en';
import { fr } from './locales/fr';

/**
 * Minimal typed i18n.
 *
 * - French is the reference language: its dictionary defines the shape every other language
 *   must follow (enforced by the `Messages` type in `locales/en/index.ts`).
 * - Keys are dot paths: `t('map.title')`.
 * - Placeholders use braces: `"{count} lieux"` + `t('x', { count: 3 })`.
 * - Plurals use two sibling keys ending in `_one` and `_other`; call `t` with the base key and
 *   a numeric `count` parameter.
 */

export const LANGUAGES = ['fr', 'en'] as const;
export type Lang = (typeof LANGUAGES)[number];

export type Messages = typeof fr;

type Join<K extends string, P> = P extends string ? `${K}.${P}` : never;
type Paths<T> = {
  [K in keyof T & string]: T[K] extends string ? K : Join<K, Paths<T[K]>>;
}[keyof T & string];
type StripPlural<K> = K extends `${infer Base}_one`
  ? Base
  : K extends `${infer Base}_other`
    ? Base
    : K;

/** Every valid translation key, with plural suffixes removed. */
export type TKey = StripPlural<Paths<Messages>>;

export type TParams = Record<string, string | number>;

const DICTIONARIES: Record<Lang, unknown> = { fr, en };

function lookup(dictionary: unknown, path: string): string | undefined {
  let node: unknown = dictionary;
  for (const part of path.split('.')) {
    if (node == null || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/** French treats 0 and 1 as singular; English only 1. */
function pluralSuffix(lang: Lang, count: number): '_one' | '_other' {
  const n = Math.abs(count);
  if (lang === 'fr') return n < 2 ? '_one' : '_other';
  return n === 1 ? '_one' : '_other';
}

function interpolate(template: string, params?: TParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

export function translate(lang: Lang, key: TKey, params?: TParams): string {
  const candidates: string[] = [];
  if (params && typeof params.count === 'number') {
    candidates.push(key + pluralSuffix(lang, params.count));
  }
  candidates.push(key);

  for (const dictionary of [DICTIONARIES[lang], DICTIONARIES.fr]) {
    for (const candidate of candidates) {
      const found = lookup(dictionary, candidate);
      if (found !== undefined) return interpolate(found, params);
    }
  }
  // A missing key should be visible during development rather than silently blank.
  return key;
}

/** Picks the app language from the device's preferred languages. */
export function resolveLanguage(preferred: readonly (string | null | undefined)[]): Lang {
  for (const code of preferred) {
    const base = code?.toLowerCase().split(/[-_]/)[0];
    if (base && (LANGUAGES as readonly string[]).includes(base)) return base as Lang;
  }
  return 'fr';
}
