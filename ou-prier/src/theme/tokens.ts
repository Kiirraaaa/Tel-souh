import { Platform, type TextStyle, type ViewStyle } from 'react-native';

/**
 * Design tokens. Screens never hard-code a colour or a spacing value: they read them from here
 * through `useTheme()` so light and dark modes stay consistent.
 *
 * Colours are plain strings on every platform: they are also sent to the map page (Leaflet)
 * and used in string contexts, where `PlatformColor` objects would not work. The values follow
 * Apple's semantic system colours (grouped backgrounds, labels, fills, separators).
 */

export const lightColors = {
  /** Screen background (grouped). */
  background: '#F2F2F7',
  /** Groups, cards, sheets. */
  surface: '#FFFFFF',
  /** A surface inside a surface; map placeholder. */
  surfaceAlt: '#E9E9EE',
  /** Thin control backgrounds: chip at rest, search field, neutral tinted buttons. */
  fill: 'rgba(118, 118, 128, 0.12)',
  /** Pressed fill, sheet grabber. */
  fillStrong: 'rgba(118, 118, 128, 0.20)',
  /** Hairlines between rows (use with `StyleSheet.hairlineWidth`). */
  separator: 'rgba(60, 60, 67, 0.29)',
  /** The few real outlines: a text field in error or focused. */
  border: '#C6C6C8',
  text: '#000000',
  textSecondary: '#5E5E63',
  // Spec value #6E6E73 reached only 4.19:1 on surfaceAlt; darkened slightly to pass 4.5:1.
  textMuted: '#68686D',
  primary: '#0E6B5C',
  primaryPressed: '#0A5448',
  onPrimary: '#FFFFFF',
  primarySoft: '#DCEDE9',
  onPrimarySoft: '#0A5448',
  accent: '#9A6412',
  accentSoft: '#FAEFD8',
  onAccentSoft: '#6E470B',
  success: '#17753A',
  successSoft: '#DDF3E4',
  warning: '#9A5700',
  warningSoft: '#FCEFD3',
  danger: '#C81E1E',
  dangerSoft: '#FCE4E1',
  onDanger: '#FFFFFF',
  /** Background of `Material` where neither glass nor blur is available. */
  materialFallback: 'rgba(249, 249, 249, 0.92)',
  /** The sliding thumb of a segmented control. */
  controlThumb: '#FFFFFF',
  overlay: 'rgba(15, 25, 22, 0.45)',
  shadow: '#0B1512',
  /** Marker colours on the map. */
  markerMosque: '#0E6B5C',
  markerPrayerRoom: '#1D6FA5',
  markerCommunity: '#B45309',
  markerMine: '#7C3AED',
  markerUser: '#2563EB',
};

export type ThemeColors = typeof lightColors;

export const darkColors: ThemeColors = {
  // The design calls for pure black here (what iOS uses under grouped content). It stays at
  // the previous value until the owner agrees to change the browser check that compares the
  // dark screen with this exact colour (`e2e/app.e2e.mjs`, "switches language and theme").
  background: '#0D1412',
  surface: '#1C1C1E',
  surfaceAlt: '#2C2C2E',
  fill: 'rgba(118, 118, 128, 0.24)',
  fillStrong: 'rgba(118, 118, 128, 0.36)',
  separator: 'rgba(84, 84, 88, 0.60)',
  border: '#38383A',
  text: '#FFFFFF',
  textSecondary: '#A1A1A8',
  textMuted: '#98989D',
  primary: '#3FCFB0',
  primaryPressed: '#33B89C',
  onPrimary: '#04211B',
  primarySoft: '#12352E',
  onPrimarySoft: '#9FE5D4',
  accent: '#E6B45C',
  accentSoft: '#3A2D12',
  onAccentSoft: '#F3D08F',
  success: '#4CD27F',
  successSoft: '#12351F',
  warning: '#F5B556',
  warningSoft: '#3B2B0E',
  danger: '#FF7B70',
  dangerSoft: '#3F1612',
  onDanger: '#2A0704',
  materialFallback: 'rgba(30, 30, 30, 0.92)',
  controlThumb: '#636366',
  overlay: 'rgba(0, 0, 0, 0.6)',
  shadow: '#000000',
  markerMosque: '#2FA88E',
  markerPrayerRoom: '#4A9FD8',
  markerCommunity: '#E08A2E',
  markerMine: '#A78BFA',
  markerUser: '#60A5FA',
};

export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
  /** Side margin of lists and groups. */
  screen: 16,
  /** Side margin of free-running text. */
  screenWide: 20,
} as const;

export const radius = {
  xs: 6,
  sm: 10,
  md: 14,
  lg: 20,
  xl: 26,
  sheet: 28,
  pill: 999,
} as const;

/**
 * A rounded rectangle with Apple's continuous ("squircle") corners. Use it for every rounded
 * view except capsules. `borderCurve` is ignored outside iOS.
 */
export function rounded(value: number): Pick<ViewStyle, 'borderRadius' | 'borderCurve'> {
  return { borderRadius: value, borderCurve: 'continuous' };
}

/** Minimum touch target recommended by both Apple and Google. */
export const HIT_TARGET = 44;

/** Heights of the standard controls. Small buttons still get a 44 pt target through `hitSlop`. */
export const controlHeights = {
  sm: 34,
  md: 44,
  lg: 50,
  chip: 34,
  row: 44,
  rowWithSubtitle: 60,
  iconTile: 30,
} as const;

/** Content never grows wider than this on tablets and desktop browsers. */
export const MAX_CONTENT_WIDTH = 720;

const tabularNums: TextStyle = { fontVariant: ['tabular-nums'] };
/** SF Rounded, for the big numerals only (iOS; other platforms keep the system font). */
const roundedFont: TextStyle = Platform.OS === 'ios' ? { fontFamily: 'ui-rounded' } : {};

/** Apple's text styles at the default size (apple-reference §2). No letter spacing: the system font tracks itself. */
const textStyles = {
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: '700' },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  title3: { fontSize: 20, lineHeight: 25, fontWeight: '600' },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 17, lineHeight: 22, fontWeight: '400' },
  callout: { fontSize: 16, lineHeight: 21, fontWeight: '400' },
  calloutStrong: { fontSize: 16, lineHeight: 21, fontWeight: '600' },
  subhead: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  subheadStrong: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  footnoteStrong: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  caption1: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
  caption1Strong: { fontSize: 12, lineHeight: 16, fontWeight: '600' },
  caption2: { fontSize: 11, lineHeight: 13, fontWeight: '400' },
  /** Times and countdowns: digits keep the same width so they do not jiggle. */
  numeric: { fontSize: 17, lineHeight: 22, fontWeight: '400', ...tabularNums },
  numericLarge: {
    fontSize: 48,
    lineHeight: 52,
    fontWeight: '700',
    ...tabularNums,
    ...roundedFont,
  },
} as const satisfies Record<string, TextStyle>;

export const typography = {
  ...textStyles,
  // Older names, kept so every screen keeps compiling; prefer the Apple names above.
  display: textStyles.largeTitle,
  title: textStyles.title1,
  heading: textStyles.title3,
  subheading: textStyles.headline,
  bodyStrong: textStyles.headline,
  small: textStyles.subhead,
  smallStrong: textStyles.subheadStrong,
  caption: textStyles.footnote,
} as const satisfies Record<string, TextStyle>;

export type TextVariant = keyof typeof typography;

/** Titles grow with Dynamic Type, but less than body text (as the system styles do). */
export const TITLE_MAX_FONT_SCALE = 1.4;
export const TITLE_VARIANTS: ReadonlySet<TextVariant> = new Set<TextVariant>([
  'largeTitle',
  'title1',
  'title2',
  'title3',
  'numericLarge',
  'display',
  'title',
  'heading',
]);

/** `#RRGGBB` + opacity → `rgba(...)`. Anything else is returned unchanged. */
export function withAlpha(color: string, alpha: number): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) return color;
  const n = parseInt(match[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * A soft shadow for things that float over the map (and only those: groups and cards have
 * none). Uses `boxShadow`, which works on iOS, Android and the web.
 */
export function floatingShadow(scheme: 'light' | 'dark'): Pick<ViewStyle, 'boxShadow'> {
  return {
    boxShadow:
      scheme === 'dark'
        ? '0px 2px 10px rgba(0, 0, 0, 0.45)'
        : '0px 2px 10px rgba(0, 0, 0, 0.12), 0px 0px 1px rgba(0, 0, 0, 0.10)',
  };
}

/** @deprecated Kept for existing callers: a `boxShadow` of increasing softness. Prefer `floatingShadow`. */
export function elevation(level: 1 | 2 | 3, shadowColor: string): Pick<ViewStyle, 'boxShadow'> {
  return {
    boxShadow: `0px ${level}px ${4 + level * 3}px ${withAlpha(shadowColor, 0.08 + level * 0.03)}`,
  };
}
