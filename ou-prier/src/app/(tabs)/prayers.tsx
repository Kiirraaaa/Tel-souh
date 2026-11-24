import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { QiblaCompass } from '@/components/QiblaCompass';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  Icon,
  Screen,
  Text,
  type IconName,
  TAB_SCREEN_EDGES,
} from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
import { METHOD_ANGLES } from '@/features/prayer/methods';
import { isFriday, type DayTimes, type PrayerName } from '@/features/prayer/prayer-times';
import { usePrayerStatus } from '@/features/prayer/usePrayerStatus';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n } from '@/i18n';
import { spacing, useTheme } from '@/theme';

type Row = { key: keyof Omit<DayTimes, 'midnight'>; icon: IconName; prayer: PrayerName | null };

const ROWS: Row[] = [
  { key: 'fajr', icon: 'weather-night', prayer: 'fajr' },
  { key: 'sunrise', icon: 'weather-sunset-up', prayer: null },
  { key: 'dhuhr', icon: 'weather-sunny', prayer: 'dhuhr' },
  { key: 'asr', icon: 'weather-sunny', prayer: 'asr' },
  { key: 'maghrib', icon: 'weather-sunset-down', prayer: 'maghrib' },
  { key: 'isha', icon: 'moon-waning-crescent', prayer: 'isha' },
];

export default function PrayersScreen() {
  // One-second refresh: this screen shows a live countdown.
  const live = usePrayerStatus(1000);
  const location = useLocation();
  const { settings, resolved } = useSettings();
  const { colors } = useTheme();
  const { t, clock, countdown, duration } = useI18n();
  const { status, now } = live;

  if (!live.hasPosition) {
    return (
      <Screen edges={TAB_SCREEN_EDGES} testID="prayers-screen">
        <EmptyState
          icon="crosshairs-gps"
          title={t('prayer.todayTitle')}
          message={t('prayer.needLocation')}>
          <View style={styles.actions}>
            {location.status !== 'unavailable' && location.canAskAgain ? (
              <Button
                title={t('map.locationAllow')}
                icon="crosshairs-gps"
                onPress={() => void location.request()}
              />
            ) : null}
            <Button
              title={t('map.locationChooseCity')}
              variant="secondary"
              onPress={() => router.push('/search')}
            />
          </View>
        </EmptyState>
      </Screen>
    );
  }

  if (!status) {
    return (
      <Screen edges={TAB_SCREEN_EDGES} testID="prayers-screen">
        <Banner tone="warning" message={t('prayer.unavailable')} />
      </Screen>
    );
  }

  const { current, next, today } = status;
  const secondsLeft = current ? (current.end.getTime() - now.getTime()) / 1000 : null;
  const secondsToNext = (next.start.getTime() - now.getTime()) / 1000;
  const friday = isFriday(now);
  const angles = METHOD_ANGLES[resolved.calcMethod];
  const placeLabel = settings.manualLocation?.label ?? t('prayer.yourPosition');
  const nameOf = (prayer: PrayerName) =>
    prayer === 'dhuhr' && friday ? t('prayer.jumua') : t(`prayer.${prayer}`);

  return (
    <Screen edges={TAB_SCREEN_EDGES} testID="prayers-screen">
      <Card tone="primary">
        <View style={styles.hero} accessibilityRole="summary">
          <Text variant="smallStrong" color="onPrimarySoft">
            {current
              ? t('prayer.nowTitle', { prayer: nameOf(current.name) })
              : t('prayer.noCurrent')}
          </Text>
          {current && secondsLeft != null ? (
            <>
              <Text variant="numericLarge" color="onPrimarySoft" testID="countdown">
                {countdown(secondsLeft)}
              </Text>
              <Text variant="small" color="onPrimarySoft">
                {t('prayer.remaining', { duration: duration(secondsLeft / 60) })} ·{' '}
                {t('prayer.until', { time: clock(current.end) })}
              </Text>
            </>
          ) : (
            <Text variant="numericLarge" color="onPrimarySoft" testID="countdown">
              {countdown(secondsToNext)}
            </Text>
          )}
          <Text variant="small" color="onPrimarySoft">
            {t('prayer.nextLine', { prayer: nameOf(next.name), time: clock(next.start) })}
          </Text>
        </View>
      </Card>

      <View style={styles.section}>
        <Text variant="heading" accessibilityRole="header">
          {t('prayer.todayTitle')}
        </Text>
        <Text variant="small" color="textSecondary">
          {t('prayer.calculatedFor', { place: placeLabel })}
        </Text>
        <Card padded={false}>
          {ROWS.map((row, index) => {
            const active = row.prayer != null && current?.name === row.prayer;
            const label = row.prayer ? nameOf(row.prayer) : t('prayer.sunrise');
            return (
              <View
                key={row.key}
                style={[
                  styles.timeRow,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: colors.separator,
                  },
                  active && { backgroundColor: colors.primarySoft },
                ]}
                accessible
                accessibilityLabel={`${label}, ${clock(today[row.key])}`}
                testID={`time-${row.key}`}>
                <Icon
                  name={row.icon}
                  size={20}
                  color={active ? 'onPrimarySoft' : row.prayer ? 'primary' : 'textMuted'}
                />
                <Text
                  variant={active ? 'bodyStrong' : 'body'}
                  color={active ? 'onPrimarySoft' : row.prayer ? 'text' : 'textSecondary'}
                  style={styles.flex}>
                  {label}
                </Text>
                <Text
                  variant="numeric"
                  color={active ? 'onPrimarySoft' : row.prayer ? 'text' : 'textSecondary'}>
                  {clock(today[row.key])}
                </Text>
              </View>
            );
          })}
        </Card>
        {friday ? (
          <Text variant="small" color="textSecondary">
            {t('prayer.fridayNote')}
          </Text>
        ) : null}
        <Text variant="small" color="textSecondary">
          {t('prayer.ishaNote', { time: clock(today.midnight) })}
        </Text>
      </View>

      <View style={styles.section}>
        <Text variant="heading" accessibilityRole="header">
          {t('prayer.qiblaTitle')}
        </Text>
        <QiblaCompass />
      </View>

      <View style={styles.section}>
        <Text variant="small" color="textSecondary">
          {t('prayer.methodLine', { method: t(`method.${resolved.calcMethod}`) })}
          {' — '}
          {angles.isha == null
            ? t('method.anglesInterval', { fajr: angles.fajr })
            : t('method.angles', { fajr: angles.fajr, isha: angles.isha })}
        </Text>
        <Text variant="caption" color="textMuted">
          {t('prayer.disclaimer')}
        </Text>
        <Button
          title={t('prayer.changeMethod')}
          variant="ghost"
          onPress={() => router.navigate('/settings')}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  hero: {
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm,
  },
  section: {
    gap: spacing.sm,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    minHeight: 52,
  },
});
