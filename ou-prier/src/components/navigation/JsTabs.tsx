import { Tabs } from 'expo-router/js-tabs';
import { StyleSheet, type ColorValue } from 'react-native';

import { Icon, type IconName } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useTheme } from '@/theme';

const tabIcon = (name: IconName) =>
  function TabIcon({ color, size }: { color: ColorValue; size: number }) {
    // The navigator always passes one of the two tint colours set below, which are strings.
    return (
      <Icon name={name} size={size} rawColor={typeof color === 'string' ? color : undefined} />
    );
  };

/**
 * The tab bar drawn in JavaScript: always on the web (the native tabs render a dark pill with
 * no icons there), and on phones when `EXPO_PUBLIC_TABS=js`.
 *
 * Styled like the classic iOS bar: a near-opaque bar material with a hairline on top, the
 * selected tab in the tint, the others in the tertiary label colour. No header here: each tab
 * that needs one has its own stack.
 */
export function JsTabs() {
  const { colors } = useTheme();
  const { t } = useI18n();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: {
          backgroundColor: colors.materialFallback,
          borderTopColor: colors.separator,
          borderTopWidth: StyleSheet.hairlineWidth,
          elevation: 0,
        },
        tabBarLabelStyle: { fontSize: 10, fontWeight: '500' },
        sceneStyle: { backgroundColor: colors.background },
      }}>
      <Tabs.Screen
        name="index"
        options={{ title: t('tabs.map'), tabBarIcon: tabIcon('map-outline') }}
      />
      <Tabs.Screen
        name="prayers"
        options={{ title: t('tabs.prayers'), tabBarIcon: tabIcon('clock-outline') }}
      />
      <Tabs.Screen
        name="settings"
        options={{ title: t('tabs.settings'), tabBarIcon: tabIcon('cog-outline') }}
      />
    </Tabs>
  );
}
