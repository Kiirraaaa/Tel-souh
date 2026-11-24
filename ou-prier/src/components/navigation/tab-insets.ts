import { Platform } from 'react-native';
import { initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * How much of the bottom of a TAB screen is covered (tab bar and home indicator), for the one
 * screen that frames itself: the map, whose sheet must rest above the bar.
 *
 * On iPhone the tab bar is the system's and the tab's content runs behind it. Each tab has its
 * own safe-area provider, so `useSafeAreaInsets().bottom` is expected to include the bar — but
 * nobody could check that on a phone. If it did not, the sheet's search field would sit under
 * the bar. Hence a floor: on an iPhone with the native bar, never less than the classic bar
 * height above the home indicator. When the inset is what we expect, the floor changes nothing.
 *
 * Not on iPad (its bar can float at the top), not with the JavaScript tabs (they take their
 * own room), not on Android or the web (the bar is outside the screen's area there).
 */

/** UIKit's tab bar on iPhone, above the home indicator. */
export const IPHONE_TAB_BAR_HEIGHT = 49;

/** True when phones use the system tab bar (see `AppTabs`): not on the web, not with the escape hatch. */
export const NATIVE_TABS = Platform.OS !== 'web' && process.env.EXPO_PUBLIC_TABS !== 'js';

export function tabBottomInset({
  platform,
  isPad,
  nativeTabs,
  insetBottom,
  windowBottom,
}: {
  platform: string;
  isPad: boolean;
  nativeTabs: boolean;
  /** `useSafeAreaInsets().bottom` inside the tab. */
  insetBottom: number;
  /** The window's own bottom inset (home indicator), without any bar. */
  windowBottom: number;
}): number {
  const inset = Number.isFinite(insetBottom) ? Math.max(0, insetBottom) : 0;
  if (platform !== 'ios' || isPad || !nativeTabs) return inset;
  const home = Number.isFinite(windowBottom) ? Math.max(0, windowBottom) : 0;
  return Math.max(inset, home + IPHONE_TAB_BAR_HEIGHT);
}

/** The bottom inset to respect inside a tab screen that draws behind the tab bar. */
export function useTabBottomInset(): number {
  const insets = useSafeAreaInsets();
  return tabBottomInset({
    platform: Platform.OS,
    isPad: Platform.OS === 'ios' && Platform.isPad,
    nativeTabs: NATIVE_TABS,
    insetBottom: insets.bottom,
    windowBottom: initialWindowMetrics?.insets.bottom ?? 0,
  });
}
