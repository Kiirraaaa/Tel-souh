import { Platform, type TextStyle } from 'react-native';

/**
 * Design tokens. Screens never hard-code a colour or a spacing value: they read them from here
 * through `useTheme()` so light and dark modes stay consistent.
 */

export const lightColors = {
  background: '#F6F5F0',
  surface: '#FFFFFF',
  surfaceAlt: '#EEECE4',
  border: '#DCD9CE',
  text: '#14231F',
  textSecondary: '#55655F',
  textMuted: '#7B8983',
  primary: '#0E6B5C',
  primaryPressed: '#0A5448',
  onPrimary: '#FFFFFF',
  primarySoft: '#DBEEE9',
  onPrimarySoft: '#0A5448',
  accent: '#9A6412',
  accentSoft: '#FAEFD8',
  onAccentSoft: '#6E470B',
  success: '#17753A',
  successSoft: '#DDF3E4',
  warning: '#A15C07',
  warningSoft: '#FCEFD3',
  danger: '#B42318',
  dangerSoft: '#FCE4E1',
  onDanger: '#FFFFFF',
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
  background: '#0D1412',
  surface: '#16201D',
  surfaceAlt: '#1E2A26',
  border: '#2C3A35',
  text: '#EAF2EF',
  textSecondary: '#A9BAB4',
  textMuted: '#82948E',
  primary: '#45C4A8',
  primaryPressed: '#35A890',
  onPrimary: '#05231D',
  primarySoft: '#163B33',
  onPrimarySoft: '#9FE5D4',
  accent: '#E6B45C',
  accentSoft: '#3A2D12',
  onAccentSoft: '#F3D08F',
  success: '#5BD08A',
  successSoft: '#12351F',
  warning: '#F0B354',
  warningSoft: '#3B2B0E',
  danger: '#FF8A7E',
  dangerSoft: '#3F1612',
  onDanger: '#2A0704',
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
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  pill: 999,
} as const;

/** Minimum touch target recommended by both Apple and Google. */
export const HIT_TARGET = 44;

/** Content never grows wider than this on tablets and desktop browsers. */
export const MAX_CONTENT_WIDTH = 720;

const tabularNums: TextStyle = { fontVariant: ['tabular-nums'] };

export const typography = {
  display: { fontSize: 34, lineHeight: 40, fontWeight: '700' },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: '700' },
  subheading: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 23, fontWeight: '400' },
  bodyStrong: { fontSize: 16, lineHeight: 23, fontWeight: '600' },
  small: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
  smallStrong: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '500' },
  /** Times and countdowns: digits keep the same width so they do not jiggle. */
  numeric: { fontSize: 16, lineHeight: 23, fontWeight: '600', ...tabularNums },
  numericLarge: { fontSize: 34, lineHeight: 40, fontWeight: '700', ...tabularNums },
} as const satisfies Record<string, TextStyle>;

export type TextVariant = keyof typeof typography;

export function elevation(level: 1 | 2 | 3, shadowColor: string) {
  const height = level * 2;
  return Platform.select({
    android: { elevation: level * 2 },
    default: {
      shadowColor,
      shadowOffset: { width: 0, height },
      shadowOpacity: 0.08 + level * 0.03,
      shadowRadius: 4 + level * 3,
    },
  });
}
