import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { QiblaCompass } from '@/components/QiblaCompass';
import { InlineNote } from '@/components/place/InlineNote';
import { heroOf, percentOf } from '@/components/prayer/hero-logic';
import { PrayerRing } from '@/components/prayer/PrayerRing';
import { timeRowMark } from '@/components/prayer/times-logic';
import {
  Button,
  EmptyState,
  InsetGroup,
  ListRow,
  RowDivider,
  Screen,
  Text,
  TAB_SCREEN_EDGES,
} from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
import { METHOD_ANGLES } from '@/features/prayer/methods';
import { isFriday, type DayTimes, type PrayerName } from '@/features/prayer/prayer-times';
import { usePrayerStatus } from '@/features/prayer/usePrayerStatus';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n } from '@/i18n';
import { controlHeights, radius, rounded, spacing, useTheme } from '@/theme';

type Row = { key: keyof Omit<DayTimes, 'midnight'>; prayer: PrayerName | null };

const ROWS: Row[] = [
  { key: 'fajr', prayer: 'fajr' },
  { key: 'sunrise', prayer: null },
  { key: 'dhuhr', prayer: 'dhuhr' },
  { key: 'asr', prayer: 'asr' },
  { key: 'maghrib', prayer: 'maghrib' },
  { key: 'isha', prayer: 'isha' },
];

export default function PrayersScreen() {
  // One-second refresh: this screen shows a live countdown.
  const live = usePrayerStatus(1000);
  const location = useLocation();
  const { settings, resolved } = useSettings();
  const { t, clock, countdown } = useI18n();
  const { status, now } = live;

  if (!live.hasPosition) {
    return (
      <Screen edges={TAB_SCREEN_EDGES} testID="prayers-screen" contentStyle={styles.centred}>
        <EmptyState
          icon="crosshairs-gps"
          title={t('prayer.todayTitle')}
          message={t('prayer.needLocation')}>
          <View style={styles.emptyActions}>
            {location.status !== 'unavailable' && location.canAskAgain ? (
              <Button
                title={t('map.locationAllow')}
                icon="crosshairs-gps"
                variant="tinted"
                onPress={() => void location.request()}
                style={styles.centredButton}
              />
            ) : null}
            <Button
              title={t('map.locationChooseCity')}
              variant="plain"
              onPress={() => router.push('/search')}
              style={styles.centredButton}
            />
          </View>
        </EmptyState>
      </Screen>
    );
  }

  if (!status) {
    return (
      <Screen edges={TAB_SCREEN_EDGES} testID="prayers-screen">
        <InlineNote tone="warning" icon="alert-circle-outline">
          {t('prayer.unavailable')}
        </InlineNote>
      </Screen>
    );
  }

  const { current, next, today } = status;
  const hero = heroOf(status, now);
  const friday = isFriday(now);
  const angles = METHOD_ANGLES[resolved.calcMethod];
  const placeLabel = settings.manualLocation?.label ?? t('prayer.yourPosition');
  const nameOf = (prayer: PrayerName) =>
    prayer === 'dhuhr' && friday ? t('prayer.jumua') : t(`prayer.${prayer}`);
  const tone = hero.endingSoon ? 'warning' : 'primary';

  return (
    <Screen edges={TAB_SCREEN_EDGES} testID="prayers-screen">
      <View style={styles.hero} accessibilityRole="summary">
        <PrayerRing
          fraction={hero.fraction}
          tone={tone}
          accessibilityLabel={t('prayer.ringAccessibility', {
            prayer: nameOf(hero.name),
            percent: percentOf(hero.fraction),
          })}
          testID="prayer-ring">
          <Text variant="title3" align="center" numberOfLines={2} style={styles.heroName}>
            {hero.kind === 'current'
              ? t('prayer.nowTitle', { prayer: nameOf(hero.name) })
              : nameOf(hero.name)}
          </Text>
          <Text
            variant="numericLarge"
            color={hero.endingSoon ? 'warning' : 'text'}
            align="center"
            numberOfLines={1}
            adjustsFontSizeToFit
            testID="countdown">
            {countdown(hero.secondsLeft)}
          </Text>
          <Text variant="subhead" color="textSecondary" align="center">
            {hero.kind === 'current'
              ? t('prayer.until', { time: clock(hero.end) })
              : t('prayer.startsAt', { time: clock(hero.end) })}
          </Text>
        </PrayerRing>
        <Text variant="subhead" color="textSecondary" align="center">
          {current
            ? t('prayer.nextLine', { prayer: nameOf(next.name), time: clock(next.start) })
            : t('prayer.noCurrent')}
        </Text>
      </View>

      <InsetGroup
        header={t('prayer.todayTitle')}
        footer={
          <>
            {t('prayer.calculatedFor', { place: placeLabel })}
            {'. '}
            {friday ? `${t('prayer.fridayNote')} ` : null}
            {t('prayer.ishaNote', { time: clock(today.midnight) })}
          </>
        }>
        {ROWS.map((row, index) => {
          const mark = timeRowMark(row.prayer, today[row.key], status);
          const running = mark === 'now';
          const past = !running && today[row.key].getTime() <= now.getTime();
          const label = row.prayer ? nameOf(row.prayer) : t('prayer.sunrise');
          const color = running ? 'primary' : past ? 'textSecondary' : 'text';
          return (
            <View key={row.key}>
              {index > 0 ? <RowDivider inset="text" /> : null}
              <View
                style={styles.timeRow}
                accessible
                accessibilityLabel={`${label}, ${clock(today[row.key])}${running ? `, ${t('prayer.nowBadge')}` : mark === 'next' ? `, ${t('prayer.nextBadge')}` : ''}`}
                testID={`time-${row.key}`}>
                <View style={styles.timeName}>
                  <Text variant={running ? 'headline' : 'body'} color={color} numberOfLines={1}>
                    {label}
                  </Text>
                  {running ? <NowBadge label={t('prayer.nowBadge')} /> : null}
                  {mark === 'next' ? (
                    <Text
                      variant="footnote"
                      color="textSecondary"
                      maxFontSizeMultiplier={1.4}
                      testID="time-next-label">
                      {t('prayer.nextBadge')}
                    </Text>
                  ) : null}
                </View>
                <Text
                  variant="numeric"
                  color={color}
                  style={running ? styles.timeStrong : undefined}>
                  {clock(today[row.key])}
                </Text>
              </View>
            </View>
          );
        })}
      </InsetGroup>
      <ChangeCityLink label={t('map.locationChooseCity')} />

      <QiblaCompass />

      <InsetGroup header={t('settings.method')} footer={t('prayer.disclaimer')}>
        <ListRow
          icon="tune-variant"
          title={t(`method.${resolved.calcMethod}`)}
          subtitle={
            angles.isha == null
              ? t('method.anglesInterval', { fajr: angles.fajr })
              : t('method.angles', { fajr: angles.fajr, isha: angles.isha })
          }
          onPress={() => router.navigate('/settings')}
          testID="prayers-method"
        />
      </InsetGroup>
    </Screen>
  );
}

/** "en cours": a small tinted capsule next to the running prayer's name. */
function NowBadge({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: colors.primarySoft }]}>
      <Text variant="caption1Strong" color="onPrimarySoft" maxFontSizeMultiplier={1.4}>
        {label}
      </Text>
    </View>
  );
}

/** The action that goes with the footer's "Calculés pour…": a plain button, lined up with it. */
function ChangeCityLink({ label }: { label: string }) {
  return (
    <Button
      title={label}
      variant="plain"
      size="sm"
      icon="magnify"
      onPress={() => router.push('/search')}
      style={styles.changeCity}
      testID="prayers-change-city"
    />
  );
}

const styles = StyleSheet.create({
  centred: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  emptyActions: {
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.md,
  },
  centredButton: {
    alignSelf: 'center',
  },
  hero: {
    alignItems: 'center',
    gap: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  heroName: {
    marginBottom: spacing.xxs,
  },
  timeRow: {
    minHeight: controlHeights.row,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 11,
  },
  timeName: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  timeStrong: {
    fontWeight: '600',
  },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    ...rounded(radius.pill),
  },
  changeCity: {
    // Lined up with the footer text above it (the row padding), right under it.
    marginTop: -spacing.md,
    marginLeft: spacing.lg - spacing.md,
  },
});
