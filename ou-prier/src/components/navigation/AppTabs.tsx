import { NativeTabs } from 'expo-router/native-tabs';

import { useI18n } from '@/i18n';
import { useTheme } from '@/theme';

import { JsTabs } from './JsTabs';

/**
 * Escape hatch: `EXPO_PUBLIC_TABS=js` (read at build time) puts the JavaScript tab bar back on
 * phones, in case the native bar misbehaves on a device.
 */
const USE_JS_TABS = process.env.EXPO_PUBLIC_TABS === 'js';

/**
 * iOS and Android: the system tab bar (UITabBarController / Material bottom navigation).
 * Only the tint and the icons are ours; the bar itself — Liquid Glass on iOS 26, its
 * minimising, its blur on older iOS — is left to the system.
 *
 * Things to know (expo-router docs, toolbox §1):
 * - every tab is rendered at once, and each one gets its own safe-area provider;
 * - the bar's height cannot be measured: overlays use `useSafeAreaInsets()`;
 * - native tabs draw no header: Prières and Réglages nest their own stack.
 */
export function AppTabs() {
  const { colors } = useTheme();
  const { t } = useI18n();

  if (USE_JS_TABS) return <JsTabs />;

  return (
    <NativeTabs tintColor={colors.primary}>
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Label>{t('tabs.map')}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="map.fill" md="map" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="prayers">
        <NativeTabs.Trigger.Label>{t('tabs.prayers')}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="clock.fill" md="schedule" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Label>{t('tabs.settings')}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="gearshape.fill" md="settings" />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
