import { isLiquidGlassAvailable } from 'expo-glass-effect';
import type { NativeStackNavigationOptions } from 'expo-router';
import { Platform } from 'react-native';

import type { ThemeColors } from '@/theme';

/**
 * iOS 26+: the system draws navigation bars in Liquid Glass, over the content, as long as no
 * header background colour is set (expo-router's `useHeaderConfigProps` makes the header
 * transparent in that case). Read once: it does not change while the app runs.
 */
export const GLASS_CHROME = (() => {
  if (Platform.OS !== 'ios') return false;
  try {
    return isLiquidGlassAvailable();
  } catch {
    return false;
  }
})();

/**
 * Header options shared by every stack: monochrome bar (title and back chevron in the label
 * colour, never the brand green), no hairline under it, the back button as a bare chevron
 * (Apple: no "Back" text, no previous title), backgrounds from the tokens.
 *
 * On iOS 26+ the bar background is left unset so that the system draws its glass; elsewhere
 * it is the screen background, so the bar and the page read as one surface.
 */
export function baseStackOptions(
  colors: ThemeColors,
  backTitle: string,
): NativeStackNavigationOptions {
  return {
    headerTintColor: colors.text,
    headerShadowVisible: false,
    headerBackButtonDisplayMode: 'minimal',
    // Not shown (minimal display), but read by VoiceOver and the long-press back menu.
    headerBackTitle: backTitle,
    headerStyle: GLASS_CHROME ? undefined : { backgroundColor: colors.background },
    // The web draws its own header: give its title the weight of an iOS bar title.
    headerTitleStyle: Platform.OS === 'web' ? { fontWeight: '600' } : undefined,
    contentStyle: { backgroundColor: colors.background },
  };
}

/**
 * Options for the stack nested in a tab (Prières, Réglages): a large title on iOS that
 * collapses into the bar on scroll; a regular header on Android and the web.
 *
 * - iOS 26+: transparent glass bar, content scrolls beneath it (the system edge effect
 *   separates them).
 * - iOS before 26: the classic look — the expanded large title sits on the page background,
 *   the collapsed bar is a system blur.
 */
export function tabStackOptions(
  colors: ThemeColors,
  backTitle: string,
): NativeStackNavigationOptions {
  const base = baseStackOptions(colors, backTitle);
  if (Platform.OS !== 'ios') return base;
  return {
    ...base,
    headerLargeTitleEnabled: true,
    headerLargeTitleShadowVisible: false,
    headerStyle: undefined,
    ...(GLASS_CHROME
      ? null
      : {
          headerTransparent: true,
          headerBlurEffect: 'systemChromeMaterial',
          headerLargeStyle: { backgroundColor: colors.background },
        }),
  };
}
