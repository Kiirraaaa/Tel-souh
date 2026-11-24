import { Stack } from 'expo-router';

import { tabStackOptions } from '@/components/navigation/chrome';
import { useI18n } from '@/i18n';
import { useTheme } from '@/theme';

/** The tab's own stack: it gives the screen its header (a large title on iOS). */
export default function SettingsStack() {
  const { colors } = useTheme();
  const { t } = useI18n();
  return (
    <Stack screenOptions={tabStackOptions(colors, t('common.back'))}>
      <Stack.Screen name="index" options={{ title: t('tabs.settings') }} />
    </Stack>
  );
}
