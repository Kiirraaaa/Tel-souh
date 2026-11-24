import { StyleSheet, View } from 'react-native';

import { InlineNote } from '@/components/place/InlineNote';
import { ReadingColumn, ReadingItem, UpdatedLine } from '@/components/settings/Reading';
import { Button, Screen, Text } from '@/components/ui';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { leaveScreen } from '@/lib/navigation';
import { spacing } from '@/theme';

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

/** When the charter's text last changed (`src/i18n/locales/*\/legal.ts`): update it with the text. */
const UPDATED = '2026-11-11';

/** The contribution rules every contributor agrees to before publishing a place. */
export default function GuidelinesScreen() {
  const { settings, update } = useSettings();
  const { t } = useI18n();
  const accepted = settings.guidelinesAcceptedAt != null;

  return (
    <Screen
      testID="guidelines-screen"
      footer={
        accepted ? (
          <InlineNote tone="success" icon="check-circle-outline">
            {t('guidelines.accepted')}
          </InlineNote>
        ) : (
          <Button
            title={t('guidelines.accept')}
            size="lg"
            fullWidth
            onPress={() => {
              update({ guidelinesAcceptedAt: new Date().toISOString() });
              leaveScreen();
            }}
            testID="accept-guidelines"
          />
        )
      }>
      <ReadingColumn>
        <Text variant="body" color="textSecondary">
          {t('guidelines.intro')}
        </Text>
        <View style={styles.rules}>
          {RULES.map((rule) => (
            <ReadingItem key={rule}>{t(rule)}</ReadingItem>
          ))}
        </View>
        <UpdatedLine date={UPDATED} />
      </ReadingColumn>
    </Screen>
  );
}

const styles = StyleSheet.create({
  rules: {
    gap: spacing.lg,
  },
});
