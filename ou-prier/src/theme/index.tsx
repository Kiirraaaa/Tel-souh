import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { Appearance, Platform, useColorScheme, type ViewStyle } from 'react-native';

import {
  darkColors,
  floatingShadow,
  lightColors,
  radius,
  spacing,
  typography,
  type ThemeColors,
} from './tokens';

export type ColorScheme = 'light' | 'dark';
export type ThemePreference = 'system' | ColorScheme;

export type Theme = {
  scheme: ColorScheme;
  colors: ThemeColors;
  spacing: typeof spacing;
  radius: typeof radius;
  typography: typeof typography;
  shadows: { floating: Pick<ViewStyle, 'boxShadow'> };
};

const LIGHT: Theme = {
  scheme: 'light',
  colors: lightColors,
  spacing,
  radius,
  typography,
  shadows: { floating: floatingShadow('light') },
};
const DARK: Theme = {
  scheme: 'dark',
  colors: darkColors,
  spacing,
  radius,
  typography,
  shadows: { floating: floatingShadow('dark') },
};

const ThemeContext = createContext<Theme>(LIGHT);

/**
 * What the native side must be told for a theme preference: a forced scheme, or `'auto'` to
 * follow the phone again. Null on the web, where there is no native appearance to set.
 */
export function nativeAppearanceFor(
  preference: ThemePreference,
  platform: string,
): 'light' | 'dark' | 'auto' | null {
  if (platform === 'web') return null;
  return preference === 'system' ? 'auto' : preference;
}

export function AppThemeProvider({
  preference,
  children,
}: {
  preference: ThemePreference;
  children: ReactNode;
}) {
  // Native chrome (tab bar, headers, keyboard, glass, alerts) follows the app's own setting,
  // not only the phone's: force the scheme, or hand it back to the system for "system".
  useEffect(() => {
    const target = nativeAppearanceFor(preference, Platform.OS);
    if (target == null) return;
    try {
      Appearance.setColorScheme(target);
    } catch {
      // Older runtimes without the override: our own views still follow `useTheme()`.
    }
  }, [preference]);

  const system = useColorScheme();
  const scheme: ColorScheme =
    preference === 'system' ? (system === 'dark' ? 'dark' : 'light') : preference;
  const theme = useMemo(() => (scheme === 'dark' ? DARK : LIGHT), [scheme]);
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

export * from './tokens';
export * from './motion';
export { useReduceMotion, useReduceTransparency } from './accessibility';
