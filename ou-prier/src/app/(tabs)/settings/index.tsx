import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { ChoiceRow, type Choice } from '@/components/ChoiceRow';
import {
  Banner,
  Card,
  ListRow,
  RowDivider,
  Screen,
  SegmentedControl,
  Text,
  TAB_SCREEN_EDGES,
} from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
import { usePlaces } from '@/features/places/PlacesProvider';
import { isPlaceError } from '@/features/places/types';
import { CALC_METHODS, METHOD_ANGLES, type CalcMethodId } from '@/features/prayer/methods';
import { useSettings } from '@/features/settings/SettingsProvider';
import { WALKING_SPEEDS, type Settings } from '@/features/settings/settings';
import { useI18n, type TKey } from '@/i18n';
import { confirmAsync } from '@/lib/actions';
import { APP_VERSION, CONTACT_EMAIL } from '@/lib/config';
import { clearAppStorage } from '@/lib/storage';
import { spacing } from '@/theme';

export default function SettingsScreen() {
  const { settings, resolved, update, reset } = useSettings();
  const location = useLocation();
  const places = usePlaces();
  const { t } = useI18n();
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [erasing, setErasing] = useState(false);

  const anglesOf = (method: CalcMethodId) => {
    const angles = METHOD_ANGLES[method];
    return angles.isha == null
      ? t('method.anglesInterval', { fajr: angles.fajr })
      : t('method.angles', { fajr: angles.fajr, isha: angles.isha });
  };

  const methodChoices: Choice<Settings['calcMethod']>[] = [
    {
      value: 'auto',
      label: t('settings.methodAuto', { method: t(`method.${resolved.calcMethod}`) }),
    },
    ...CALC_METHODS.map((method) => ({
      value: method,
      label: t(`method.${method}`),
      detail: anglesOf(method),
    })),
  ];

  const highLatChoices: Choice<Settings['highLatitudeRule']>[] = [
    { value: 'auto', label: t('settings.highLatAuto') },
    { value: 'middle', label: t('settings.highLatMiddle') },
    { value: 'seventh', label: t('settings.highLatSeventh') },
    { value: 'twilight', label: t('settings.highLatTwilight') },
  ];

  const languageChoices: Choice<Settings['language']>[] = [
    { value: 'system', label: t('settings.languageSystem') },
    { value: 'fr', label: 'Français' },
    { value: 'en', label: 'English' },
  ];

  const walkingValue = String(
    WALKING_SPEEDS.reduce((best, speed) =>
      Math.abs(speed - settings.walkingSpeedKmh) < Math.abs(best - settings.walkingSpeedKmh)
        ? speed
        : best,
    ),
  );

  const onErase = async () => {
    const confirmed = await confirmAsync({
      title: t('settings.eraseTitle'),
      message:
        places.mode === 'community'
          ? t('settings.eraseBodyCommunity')
          : t('settings.eraseBodyDevice'),
      confirmLabel: t('settings.erase'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!confirmed) return;
    setErasing(true);
    setMessage(null);
    try {
      await places.deleteMyData();
      await clearAppStorage();
      // Keep the introduction dismissed: the person erasing their data already knows the app.
      reset();
      update({ onboardingDone: true });
      setMessage({ tone: 'success', text: t('settings.erased') });
    } catch (cause) {
      const key: TKey = `errors.${isPlaceError(cause) ? cause.code : 'unknown'}`;
      setMessage({ tone: 'danger', text: t(key) });
    } finally {
      setErasing(false);
    }
  };

  return (
    <Screen edges={TAB_SCREEN_EDGES} testID="settings-screen">
      <Section title={t('settings.prayerSection')}>
        <Card padded={false}>
          <ChoiceRow
            title={t('settings.method')}
            icon="clock-outline"
            hint={t('settings.methodHint')}
            choices={methodChoices}
            value={settings.calcMethod}
            onChange={(calcMethod) => update({ calcMethod })}
            testID="setting-method"
          />
          <RowDivider />
          <View style={styles.inline}>
            <Text variant="body">{t('settings.madhab')}</Text>
            <Text variant="caption" color="textSecondary">
              {t('settings.madhabHint')}
            </Text>
            <SegmentedControl
              accessibilityLabel={t('settings.madhab')}
              options={[
                { value: 'shafi', label: t('settings.madhabShafi') },
                { value: 'hanafi', label: t('settings.madhabHanafi') },
              ]}
              value={settings.madhab}
              onChange={(madhab) => update({ madhab })}
              testID="setting-madhab"
            />
          </View>
          <RowDivider inset="text" />
          <ChoiceRow
            title={t('settings.highLatitude')}
            icon="weather-night"
            hint={t('settings.highLatitudeHint')}
            choices={highLatChoices}
            value={settings.highLatitudeRule}
            onChange={(highLatitudeRule) => update({ highLatitudeRule })}
            testID="setting-highlat"
          />
        </Card>
      </Section>

      <Section title={t('settings.displaySection')}>
        <Card padded={false}>
          <ChoiceRow
            title={t('settings.language')}
            icon="translate"
            choices={languageChoices}
            value={settings.language}
            onChange={(language) => update({ language })}
            testID="setting-language"
          />
          <RowDivider />
          <View style={styles.inline}>
            <Text variant="body">{t('settings.theme')}</Text>
            <SegmentedControl
              accessibilityLabel={t('settings.theme')}
              options={[
                { value: 'system', label: t('settings.themeSystem') },
                { value: 'light', label: t('settings.themeLight') },
                { value: 'dark', label: t('settings.themeDark') },
              ]}
              value={settings.theme}
              onChange={(theme) => update({ theme })}
              testID="setting-theme"
            />
          </View>
          <RowDivider inset="text" />
          <View style={styles.inline}>
            <Text variant="body">{t('settings.timeFormat')}</Text>
            <SegmentedControl
              accessibilityLabel={t('settings.timeFormat')}
              options={[
                { value: 'system', label: t('settings.timeFormatSystem') },
                { value: '24h', label: '24 h' },
                { value: '12h', label: '12 h' },
              ]}
              value={settings.timeFormat}
              onChange={(timeFormat) => update({ timeFormat })}
              testID="setting-time"
            />
          </View>
          <RowDivider inset="text" />
          <View style={styles.inline}>
            <Text variant="body">{t('settings.distanceUnit')}</Text>
            <SegmentedControl
              accessibilityLabel={t('settings.distanceUnit')}
              options={[
                { value: 'system', label: t('settings.distanceSystem') },
                { value: 'km', label: 'km' },
                { value: 'mi', label: 'mi' },
              ]}
              value={settings.distanceUnit}
              onChange={(distanceUnit) => update({ distanceUnit })}
              testID="setting-distance"
            />
          </View>
          <RowDivider inset="text" />
          <View style={styles.inline}>
            <Text variant="body">{t('settings.walkingSpeed')}</Text>
            <SegmentedControl
              accessibilityLabel={t('settings.walkingSpeed')}
              options={[
                { value: String(WALKING_SPEEDS[0]), label: t('settings.walkSlow') },
                { value: String(WALKING_SPEEDS[1]), label: t('settings.walkNormal') },
                { value: String(WALKING_SPEEDS[2]), label: t('settings.walkFast') },
              ]}
              value={walkingValue}
              onChange={(speed) => update({ walkingSpeedKmh: Number(speed) })}
              testID="setting-walking"
            />
          </View>
        </Card>
      </Section>

      <Section title={t('settings.locationSection')}>
        <Card padded={false}>
          <ListRow
            icon="crosshairs-gps"
            title={
              settings.manualLocation
                ? settings.manualLocation.label
                : location.position
                  ? t('settings.locationDevice')
                  : t('settings.locationNone')
            }
          />
          <RowDivider />
          <ListRow
            icon="magnify"
            title={t('settings.chooseCity')}
            onPress={() => router.push('/search')}
            testID="settings-search"
          />
          {settings.manualLocation ? (
            <>
              <RowDivider />
              <ListRow
                icon="refresh"
                title={t('settings.backToDevice')}
                chevron={false}
                onPress={() => {
                  update({ manualLocation: null });
                  if (location.status !== 'granted') void location.request();
                }}
                testID="settings-clear-city"
              />
            </>
          ) : null}
        </Card>
      </Section>

      <Section title={t('settings.dataSection')}>
        <Card padded={false}>
          <ListRow
            icon={places.mode === 'community' ? 'account-group' : 'lock-outline'}
            title={t('settings.sharing')}
            subtitle={places.mode === 'device' ? t('settings.sharingDeviceHint') : undefined}
            value={
              places.mode === 'community'
                ? t('settings.sharingCommunity')
                : t('settings.sharingDevice')
            }
          />
          <RowDivider />
          <ListRow
            icon="map-marker-outline"
            title={t('settings.myPlaces')}
            onPress={() => router.push('/my-places')}
            testID="settings-my-places"
          />
          <RowDivider />
          <ListRow
            icon="delete-outline"
            title={t('settings.erase')}
            destructive
            chevron={false}
            onPress={erasing ? undefined : () => void onErase()}
            testID="settings-erase"
          />
        </Card>
        {message ? (
          <Banner tone={message.tone} message={message.text} testID="settings-message" />
        ) : null}
      </Section>

      <Section title={t('settings.aboutSection')}>
        <Card padded={false}>
          <ListRow
            icon="shield-check-outline"
            title={t('settings.guidelines')}
            onPress={() => router.push('/guidelines')}
            testID="settings-guidelines"
          />
          <RowDivider />
          <ListRow
            icon="lock-outline"
            title={t('settings.privacy')}
            onPress={() => router.push('/privacy')}
            testID="settings-privacy"
          />
          {CONTACT_EMAIL ? (
            <>
              <RowDivider />
              <ListRow
                icon="email-outline"
                title={t('settings.contact')}
                value={CONTACT_EMAIL}
                chevron={false}
                onPress={() => void openMail(CONTACT_EMAIL)}
              />
            </>
          ) : null}
          <RowDivider />
          <ListRow icon="information-outline" title={t('settings.version')} value={APP_VERSION} />
        </Card>
      </Section>
    </Screen>
  );
}

/** Opens the mail app; `openLink` only handles web addresses. */
async function openMail(address: string): Promise<void> {
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) return;
  await Linking.openURL(`mailto:${address}`).catch(() => undefined);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text
        variant="footnote"
        color="textSecondary"
        accessibilityRole="header"
        style={styles.sectionTitle}>
        {title}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  // Lined up with the text of the rows below, as iOS section headers are.
  sectionTitle: {
    paddingHorizontal: spacing.lg,
  },
  section: {
    gap: spacing.sm,
  },
  inline: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
});
