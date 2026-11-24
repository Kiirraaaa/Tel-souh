import { router } from 'expo-router';
import { useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';

import { ChoiceRow, type Choice } from '@/components/ChoiceRow';
import { InlineNote } from '@/components/place/InlineNote';
import { SegmentedRow } from '@/components/settings/SegmentedRow';
import {
  InsetGroup,
  ListRow,
  RowDivider,
  Screen,
  SwitchRow,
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
import { haptics, setHapticsEnabled } from '@/lib/haptics';
import { clearAppStorage } from '@/lib/storage';
import { spacing, type ThemeColors } from '@/theme';

/** One tile colour per group, as in iOS Settings. */
const TILE: Record<'prayer' | 'places' | 'appearance' | 'about', keyof ThemeColors> = {
  prayer: 'primary',
  places: 'markerPrayerRoom',
  appearance: 'markerMine',
  about: 'textMuted',
};

/** Apple's map exists on iPhone only: elsewhere the OpenStreetMap map is always used. */
const HAS_MAP_CHOICE = Platform.OS === 'ios';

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
      short: t('settings.auto'),
    },
    ...CALC_METHODS.map((method) => ({
      value: method,
      label: t(`method.${method}`),
      detail: anglesOf(method),
    })),
  ];

  const highLatChoices: Choice<Settings['highLatitudeRule']>[] = [
    { value: 'auto', label: t('settings.highLatAuto'), short: t('settings.auto') },
    { value: 'middle', label: t('settings.highLatMiddle') },
    { value: 'seventh', label: t('settings.highLatSeventh') },
    { value: 'twilight', label: t('settings.highLatTwilight') },
  ];

  const languageChoices: Choice<Settings['language']>[] = [
    { value: 'system', label: t('settings.languageSystem'), short: t('settings.auto') },
    { value: 'fr', label: 'Français' },
    { value: 'en', label: 'English' },
  ];

  const mapEngineChoices: Choice<Settings['mapEngine']>[] = [
    { value: 'system', label: t('settings.mapEngineSystem') },
    { value: 'osm', label: t('settings.mapEngineOsm') },
  ];

  const walkingValue = String(
    WALKING_SPEEDS.reduce((best, speed) =>
      Math.abs(speed - settings.walkingSpeedKmh) < Math.abs(best - settings.walkingSpeedKmh)
        ? speed
        : best,
    ),
  );

  const onHaptics = (on: boolean) => {
    update({ haptics: on });
    if (on) {
      // Let the person feel what they just turned on: one tick, right away (the provider
      // mirrors the setting a moment later).
      setHapticsEnabled(true);
      haptics.selection();
    }
  };

  const eraseBody =
    places.mode === 'community' ? t('settings.eraseBodyCommunity') : t('settings.eraseBodyDevice');

  const onErase = async () => {
    const confirmed = await confirmAsync({
      title: t('settings.eraseTitle'),
      message: eraseBody,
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
    <Screen edges={TAB_SCREEN_EDGES} testID="settings-screen" contentStyle={styles.content}>
      <InsetGroup header={t('settings.prayerSection')}>
        <ChoiceRow
          title={t('settings.method')}
          icon="tune-variant"
          iconColor={TILE.prayer}
          hint={t('settings.methodHint')}
          choices={methodChoices}
          value={settings.calcMethod}
          onChange={(calcMethod) => update({ calcMethod })}
          testID="setting-method"
        />
        <RowDivider />
        <SegmentedRow
          title={t('settings.madhab')}
          icon="school"
          iconColor={TILE.prayer}
          hint={t('settings.madhabHint')}
          options={[
            { value: 'shafi', label: t('settings.madhabShafi') },
            { value: 'hanafi', label: t('settings.madhabHanafi') },
          ]}
          value={settings.madhab}
          onChange={(madhab) => update({ madhab })}
          testID="setting-madhab"
        />
        <RowDivider />
        <ChoiceRow
          title={t('settings.highLatitude')}
          icon="weather-night"
          iconColor={TILE.prayer}
          hint={t('settings.highLatitudeHint')}
          choices={highLatChoices}
          value={settings.highLatitudeRule}
          onChange={(highLatitudeRule) => update({ highLatitudeRule })}
          testID="setting-highlat"
        />
        <RowDivider />
        <SegmentedRow
          title={t('settings.timeFormat')}
          icon="clock-outline"
          iconColor={TILE.prayer}
          options={[
            { value: 'system', label: t('settings.timeFormatSystem') },
            { value: '24h', label: '24 h' },
            { value: '12h', label: '12 h' },
          ]}
          value={settings.timeFormat}
          onChange={(timeFormat) => update({ timeFormat })}
          testID="setting-time"
        />
      </InsetGroup>

      <InsetGroup
        header={t('settings.placesSection')}
        footer={places.mode === 'device' ? t('settings.sharingDeviceHint') : undefined}>
        <SegmentedRow
          title={t('settings.distanceUnit')}
          icon="directions"
          iconColor={TILE.places}
          options={[
            { value: 'system', label: t('settings.distanceSystem') },
            { value: 'km', label: 'km' },
            { value: 'mi', label: 'mi' },
          ]}
          value={settings.distanceUnit}
          onChange={(distanceUnit) => update({ distanceUnit })}
          testID="setting-distance"
        />
        <RowDivider />
        <SegmentedRow
          title={t('settings.walkingSpeed')}
          icon="walk"
          iconColor={TILE.places}
          options={[
            { value: String(WALKING_SPEEDS[0]), label: t('settings.walkSlow') },
            { value: String(WALKING_SPEEDS[1]), label: t('settings.walkNormal') },
            { value: String(WALKING_SPEEDS[2]), label: t('settings.walkFast') },
          ]}
          value={walkingValue}
          onChange={(speed) => update({ walkingSpeedKmh: Number(speed) })}
          testID="setting-walking"
        />
        <RowDivider />
        <ListRow
          icon="crosshairs-gps"
          iconColor={TILE.places}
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
          iconColor={TILE.places}
          title={t('settings.chooseCity')}
          onPress={() => router.push('/search')}
          testID="settings-search"
        />
        {settings.manualLocation ? (
          <>
            <RowDivider />
            <ListRow
              icon="refresh"
              iconColor={TILE.places}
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
        <RowDivider />
        <ListRow
          icon="map-marker-outline"
          iconColor={TILE.places}
          title={t('settings.myPlaces')}
          onPress={() => router.push('/my-places')}
          testID="settings-my-places"
        />
        <RowDivider />
        <ListRow
          icon={places.mode === 'community' ? 'account-group' : 'lock-outline'}
          iconColor={TILE.places}
          title={t('settings.sharing')}
          value={
            places.mode === 'community'
              ? t('settings.sharingCommunity')
              : t('settings.sharingDevice')
          }
        />
      </InsetGroup>

      <InsetGroup header={t('settings.displaySection')} footer={t('settings.hapticsHint')}>
        <ChoiceRow
          title={t('settings.language')}
          icon="translate"
          iconColor={TILE.appearance}
          choices={languageChoices}
          value={settings.language}
          onChange={(language) => update({ language })}
          testID="setting-language"
        />
        <RowDivider />
        <SegmentedRow
          title={t('settings.theme')}
          icon="weather-sunny"
          iconColor={TILE.appearance}
          options={[
            { value: 'system', label: t('settings.themeSystem') },
            { value: 'light', label: t('settings.themeLight') },
            { value: 'dark', label: t('settings.themeDark') },
          ]}
          value={settings.theme}
          onChange={(theme) => update({ theme })}
          testID="setting-theme"
        />
        <RowDivider />
        <SwitchRow
          icon="vibrate"
          iconColor={TILE.appearance}
          title={t('settings.haptics')}
          value={settings.haptics}
          onValueChange={onHaptics}
          testID="setting-haptics"
        />
        {HAS_MAP_CHOICE ? (
          <>
            <RowDivider />
            <ChoiceRow
              title={t('settings.mapEngine')}
              icon="map-outline"
              iconColor={TILE.appearance}
              hint={t('settings.mapEngineHint')}
              choices={mapEngineChoices}
              value={settings.mapEngine}
              onChange={(mapEngine) => update({ mapEngine })}
              testID="setting-map-engine"
            />
          </>
        ) : null}
      </InsetGroup>

      <InsetGroup header={t('settings.aboutSection')}>
        <ListRow
          icon="shield-check-outline"
          iconColor={TILE.about}
          title={t('settings.guidelines')}
          onPress={() => router.push('/guidelines')}
          testID="settings-guidelines"
        />
        <RowDivider />
        <ListRow
          icon="lock-outline"
          iconColor={TILE.about}
          title={t('settings.privacy')}
          onPress={() => router.push('/privacy')}
          testID="settings-privacy"
        />
        {CONTACT_EMAIL ? (
          <>
            <RowDivider />
            <ListRow
              icon="email-outline"
              iconColor={TILE.about}
              title={t('settings.contact')}
              value={CONTACT_EMAIL}
              chevron={false}
              onPress={() => void openMail(CONTACT_EMAIL)}
            />
          </>
        ) : null}
        <RowDivider />
        <ListRow
          icon="information-outline"
          iconColor={TILE.about}
          title={t('settings.version')}
          value={APP_VERSION}
        />
      </InsetGroup>

      {/* Alone at the bottom, in red, with what it does written underneath. */}
      <View style={styles.erase}>
        <InsetGroup header={t('settings.dataSection')} footer={eraseBody}>
          <ListRow
            icon="delete-outline"
            title={t('settings.erase')}
            destructive
            chevron={false}
            onPress={erasing ? undefined : () => void onErase()}
            testID="settings-erase"
          />
        </InsetGroup>
        {message ? (
          <InlineNote
            tone={message.tone}
            icon={message.tone === 'success' ? 'check-circle-outline' : 'alert-circle-outline'}
            alert={message.tone === 'danger'}
            testID="settings-message">
            {message.text}
          </InlineNote>
        ) : null}
      </View>
    </Screen>
  );
}

/** Opens the mail app; `openLink` only handles web addresses. */
async function openMail(address: string): Promise<void> {
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) return;
  await Linking.openURL(`mailto:${address}`).catch(() => undefined);
}

const styles = StyleSheet.create({
  // iOS Settings keeps more air between groups than between the rows of one group.
  content: {
    gap: spacing.xl,
  },
  erase: {
    gap: spacing.md,
  },
});
