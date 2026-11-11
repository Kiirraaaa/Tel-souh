import { StyleSheet, View } from 'react-native';

import { Button, Card, Screen, Text } from '@/components/ui';
import { useI18n, type TKey } from '@/i18n';
import { openLink } from '@/lib/actions';
import { CONTACT_EMAIL } from '@/lib/config';
import { spacing } from '@/theme';

const SECTIONS: { title: TKey; body: TKey }[] = [
  { title: 'privacy.notTitle', body: 'privacy.notBody' },
  { title: 'privacy.locationTitle', body: 'privacy.locationBody' },
  { title: 'privacy.networkTitle', body: 'privacy.networkBody' },
  { title: 'privacy.contributionsTitle', body: 'privacy.contributionsBody' },
  { title: 'privacy.sourcesTitle', body: 'privacy.sourcesBody' },
];

/** What the app does with data, in plain words, and where its data comes from. */
export default function PrivacyScreen() {
  const { t } = useI18n();

  return (
    <Screen testID="privacy-screen">
      {SECTIONS.map((section) => (
        <Card key={section.title}>
          <View style={styles.section}>
            <Text variant="subheading" accessibilityRole="header">
              {t(section.title)}
            </Text>
            <Text variant="body" color="textSecondary">
              {t(section.body)}
            </Text>
            {section.title === 'privacy.sourcesTitle' ? (
              <Button
                title={t('privacy.osmCopyright')}
                variant="ghost"
                icon="open-in-new"
                onPress={() => void openLink('https://www.openstreetmap.org/copyright')}
              />
            ) : null}
          </View>
        </Card>
      ))}
      {CONTACT_EMAIL ? (
        <Card>
          <View style={styles.section}>
            <Text variant="subheading" accessibilityRole="header">
              {t('privacy.contactTitle')}
            </Text>
            <Text variant="body" color="textSecondary" selectable>
              {t('privacy.contactBody', { email: CONTACT_EMAIL })}
            </Text>
          </View>
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.sm,
  },
});
