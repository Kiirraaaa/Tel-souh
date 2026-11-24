import { StyleSheet } from 'react-native';

import { ReadingColumn, ReadingSection, UpdatedLine } from '@/components/settings/Reading';
import { Button, Screen, Text, type IconName } from '@/components/ui';
import { useI18n, type TKey } from '@/i18n';
import { openLink } from '@/lib/actions';
import { CONTACT_EMAIL } from '@/lib/config';

const SECTIONS: { title: TKey; body: TKey; icon: IconName }[] = [
  { title: 'privacy.notTitle', body: 'privacy.notBody', icon: 'shield-check-outline' },
  { title: 'privacy.locationTitle', body: 'privacy.locationBody', icon: 'crosshairs-gps' },
  { title: 'privacy.networkTitle', body: 'privacy.networkBody', icon: 'web' },
  { title: 'privacy.contributionsTitle', body: 'privacy.contributionsBody', icon: 'account-group' },
  { title: 'privacy.sourcesTitle', body: 'privacy.sourcesBody', icon: 'library' },
];

/** When the privacy text last changed (`src/i18n/locales/*\/legal.ts`): update it with the text. */
const UPDATED = '2026-11-24';

/** What the app does with data, in plain words, and where its data comes from. */
export default function PrivacyScreen() {
  const { t } = useI18n();

  return (
    <Screen testID="privacy-screen">
      <ReadingColumn>
        {SECTIONS.map((section) => (
          <ReadingSection key={section.title} title={t(section.title)} icon={section.icon}>
            <Text variant="body">{t(section.body)}</Text>
            {section.title === 'privacy.sourcesTitle' ? (
              <Button
                title={t('privacy.osmCopyright')}
                variant="plain"
                size="sm"
                icon="open-in-new"
                onPress={() => void openLink('https://www.openstreetmap.org/copyright')}
                style={styles.link}
              />
            ) : null}
          </ReadingSection>
        ))}
        {CONTACT_EMAIL ? (
          <ReadingSection title={t('privacy.contactTitle')} icon="email-outline">
            <Text variant="body" selectable>
              {t('privacy.contactBody', { email: CONTACT_EMAIL })}
            </Text>
          </ReadingSection>
        ) : null}
        <UpdatedLine date={UPDATED} />
      </ReadingColumn>
    </Screen>
  );
}

const styles = StyleSheet.create({
  // A plain button: its text lines up with the paragraph above.
  link: {
    marginLeft: -12,
  },
});
