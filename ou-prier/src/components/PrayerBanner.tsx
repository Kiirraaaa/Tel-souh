import { Pressable, StyleSheet, View } from 'react-native';

import { Icon, Text } from '@/components/ui';
import type { LivePrayerStatus } from '@/features/prayer/usePrayerStatus';
import { useI18n } from '@/i18n';
import { elevation, radius, spacing, useTheme } from '@/theme';

/**
 * The one-line answer to "which prayer is it, and how long do I have?", shown on top of the map.
 * Hidden when the position is unknown (the times would be meaningless).
 */
export function PrayerBanner({ live, onPress }: { live: LivePrayerStatus; onPress: () => void }) {
  const { colors } = useTheme();
  const { t, clock, duration } = useI18n();
  const { status, minutesRemaining } = live;
  if (!status) return null;

  const { current, next } = status;
  const urgent = current != null && minutesRemaining != null && minutesRemaining <= 20;
  const title = current
    ? t('prayer.nowTitle', { prayer: t(`prayer.${current.name}`) })
    : t('prayer.noCurrent');
  const detail =
    current && minutesRemaining != null
      ? `${t('prayer.remaining', { duration: duration(minutesRemaining) })} · ${t('prayer.until', { time: clock(current.end) })}`
      : t('prayer.nextLine', { prayer: t(`prayer.${next.name}`), time: clock(next.start) });

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${detail}`}
      testID="prayer-banner"
      style={({ pressed }) => [
        styles.banner,
        {
          backgroundColor: urgent ? colors.accentSoft : colors.surface,
          borderColor: urgent ? colors.accent : colors.border,
          opacity: pressed ? 0.85 : 1,
        },
        elevation(2, colors.shadow),
      ]}>
      <Icon name="clock-outline" size={22} color={urgent ? 'accent' : 'primary'} />
      <View style={styles.texts}>
        <Text variant="smallStrong" color={urgent ? 'onAccentSoft' : 'text'} numberOfLines={1}>
          {title}
        </Text>
        <Text variant="caption" color={urgent ? 'onAccentSoft' : 'textSecondary'} numberOfLines={1}>
          {detail}
        </Text>
      </View>
      <Icon name="chevron-right" size={20} color="textMuted" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 52,
  },
  texts: {
    flex: 1,
  },
});
