import { Platform, StyleSheet, View } from 'react-native';

import { isEndingSoon } from '@/components/prayer/hero-logic';
import { Icon, Material, PressableScale, Text, useMaterialKind } from '@/components/ui';
import type { LivePrayerStatus } from '@/features/prayer/usePrayerStatus';
import { useI18n } from '@/i18n';
import { spacing, useTheme } from '@/theme';

/**
 * The one-line answer to "which prayer is it, and how long do I have?", shown on top of the map.
 * Hidden when the position is unknown (the times would be meaningless).
 */
export function PrayerBanner({ live, onPress }: { live: LivePrayerStatus; onPress: () => void }) {
  const { shadows } = useTheme();
  const materialKind = useMaterialKind();
  const { t, clock, duration } = useI18n();
  const { status, minutesRemaining } = live;
  if (!status) return null;

  const { current, next } = status;
  const urgent = current != null && isEndingSoon(minutesRemaining);
  const title = current
    ? t('prayer.nowTitle', { prayer: t(`prayer.${current.name}`) })
    : t('prayer.noCurrent');
  const detail =
    current && minutesRemaining != null
      ? `${t('prayer.remaining', { duration: duration(minutesRemaining) })} · ${t('prayer.until', { time: clock(current.end) })}`
      : t('prayer.nextLine', { prayer: t(`prayer.${next.name}`), time: clock(next.start) });

  return (
    <PressableScale
      onPress={onPress}
      // It floats over the map on glass: no dimming (glass disappears under opacity).
      dim={false}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${detail}`}
      testID="prayer-banner"
      style={[styles.shadowBox, materialKind !== 'glass' && shadows.floating]}>
      <Material interactive style={styles.banner}>
        <Icon name="clock-outline" size={22} color={urgent ? 'warning' : 'primary'} />
        <View style={styles.texts}>
          <Text variant="subheadStrong" numberOfLines={1} maxFontSizeMultiplier={1.4}>
            {title}
          </Text>
          <Text
            variant="footnote"
            color={urgent ? 'warning' : 'textSecondary'}
            numberOfLines={1}
            maxFontSizeMultiplier={1.4}
            style={styles.tabular}>
            {detail}
          </Text>
        </View>
        <Icon
          name="chevron-right"
          size={Platform.OS === 'ios' ? 13 : 20}
          color="textMuted"
          weight="semibold"
        />
      </Material>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  shadowBox: {
    borderRadius: 999,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.lg,
    borderRadius: 999,
    minHeight: 52,
  },
  texts: {
    flex: 1,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
