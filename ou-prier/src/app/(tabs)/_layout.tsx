import { Tabs } from 'expo-router/js-tabs';
import type { ColorValue } from 'react-native';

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

export default function TabsLayout() {
  const { colors } = useTheme();
  const { t } = useI18n();

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.text,
        headerShadowVisible: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border },
        sceneStyle: { backgroundColor: colors.background },
      }}>
      <Tabs.Screen
        name="index"
        options={{ title: t('tabs.map'), headerShown: false, tabBarIcon: tabIcon('map-outline') }}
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
