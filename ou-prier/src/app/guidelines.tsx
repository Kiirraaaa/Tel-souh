import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { Banner, Button, Card, Screen, Text } from '@/components/ui';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { radius, spacing, useTheme } from '@/theme';

const RULES: TKey[] = [
  'guidelines.rule1',
  'guidelines.rule2',
  'guidelines.rule3',
  'guidelines.rule4',
  'guidelines.rule5',
  'guidelines.rule6',
  'guidelines.rule7',
  'guidelines.rule8',
];

/** The contribution rules every contributor agrees to before publishing a place. */
export default function GuidelinesScreen() {
  const { settings, update } = useSettings();
  const { colors } = useTheme();
  const { t } = useI18n();
  const accepted = settings.guidelinesAcceptedAt != null;

  return (
    <Screen
      testID="guidelines-screen"
      footer={
        accepted ? (
          <Banner tone="success" message={t('guidelines.accepted')} />
        ) : (
          <Button
            title={t('guidelines.accept')}
            size="lg"
            fullWidth
            onPress={() => {
              update({ guidelinesAcceptedAt: new Date().toISOString() });
              if (router.canGoBack()) router.back();
            }}
            testID="accept-guidelines"
          />
        )
      }>
      <Text variant="body" color="textSecondary">
        {t('guidelines.intro')}
      </Text>
      <Card>
        <View style={styles.rules}>
          {RULES.map((rule, index) => (
            <View key={rule} style={styles.rule}>
              <View style={[styles.number, { backgroundColor: colors.primarySoft }]}>
                <Text variant="smallStrong" color="onPrimarySoft">
                  {index + 1}
                </Text>
              </View>
              <Text variant="body" style={styles.flex}>
                {t(rule)}
              </Text>
            </View>
          ))}
        </View>
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  rules: {
    gap: spacing.lg,
  },
  rule: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  number: {
    width: 28,
    height: 28,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
