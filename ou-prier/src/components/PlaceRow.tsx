import { Pressable, StyleSheet, View } from 'react-native';

import { Chip, Icon, Text } from '@/components/ui';
import { trustLevel, type PlaceWithDistance } from '@/features/places/logic';
import {
  CATEGORY_ICONS,
  TRUST_ICONS,
  TRUST_TONES,
  categoryKey,
  placeColor,
  placeTitle,
  trustKey,
} from '@/features/places/presentation';
import { reachability, type PrayerName } from '@/features/prayer/prayer-times';
import { useI18n } from '@/i18n';
import { HIT_TARGET, radius, spacing, useTheme } from '@/theme';

export type PlaceRowProps = {
  entry: PlaceWithDistance;
  /** The prayer whose time is running and the minutes left, to say whether the place is reachable. */
  running?: { prayer: PrayerName; minutesLeft: number } | null;
  selected?: boolean;
  onPress: () => void;
  testID?: string;
};

/** One place in a list: what it is, how far, how trustworthy, and whether there is time to get there. */
export function PlaceRow({ entry, running, selected = false, onPress, testID }: PlaceRowProps) {
  const { colors } = useTheme();
  const { t, distance, duration } = useI18n();
  const { place, meters, walkMinutes } = entry;

  const title = placeTitle(place, t);
  const level = trustLevel(place);
  const access = place.amenities.includes('dedicated')
    ? t('amenity.dedicated')
    : place.amenities.includes('ask_staff')
      ? t('amenity.ask_staff')
      : null;
  const subtitle = [place.name.trim() ? t(categoryKey(place.category)) : null, access]
    .filter(Boolean)
    .join(' · ');

  const reach =
    running && walkMinutes != null ? reachability(walkMinutes, running.minutesLeft) : null;
  const reachLabel =
    reach === 'comfortable'
      ? t('map.reachComfortable')
      : reach === 'tight'
        ? t('map.reachTight')
        : reach === 'too_far' && running
          ? t('map.reachTooFar', { prayer: t(`prayer.${running.prayer}`) })
          : null;

  const distanceLabel = meters != null ? distance(meters) : null;
  const walkLabel =
    walkMinutes != null ? t('map.walk', { duration: duration(Math.max(1, walkMinutes)) }) : null;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[
        title,
        subtitle,
        distanceLabel,
        walkLabel,
        t(trustKey(level)),
        reachLabel,
      ]
        .filter(Boolean)
        .join(', ')}
      testID={testID}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: selected ? colors.primarySoft : colors.surface,
          borderColor: selected ? colors.primary : colors.border,
          opacity: pressed ? 0.75 : 1,
        },
      ]}>
      <View style={[styles.badge, { backgroundColor: colors[placeColor(place)] }]}>
        <Icon name={CATEGORY_ICONS[place.category]} size={20} rawColor="#FFFFFF" />
      </View>

      <View style={styles.body}>
        <View style={styles.titleLine}>
          <Text variant="bodyStrong" numberOfLines={1} style={styles.title}>
            {title}
          </Text>
          {distanceLabel ? (
            <Text variant="smallStrong" color="textSecondary">
              {distanceLabel}
            </Text>
          ) : null}
        </View>

        {subtitle || walkLabel ? (
          <View style={styles.titleLine}>
            <Text variant="small" color="textSecondary" numberOfLines={1} style={styles.title}>
              {subtitle}
            </Text>
            {walkLabel ? (
              <Text variant="small" color="textSecondary">
                {walkLabel}
              </Text>
            ) : null}
          </View>
        ) : null}

        <View style={styles.chips}>
          {level !== 'reference' ? (
            <Chip
              label={t(trustKey(level))}
              icon={TRUST_ICONS[level]}
              tone={TRUST_TONES[level]}
              size="sm"
            />
          ) : null}
          {place.ownerConsent ? (
            <Chip
              label={t('trust.ownerConsent')}
              icon="handshake-outline"
              tone="primary"
              size="sm"
            />
          ) : null}
          {reachLabel ? (
            <Chip
              label={reachLabel}
              icon="walk"
              tone={reach === 'comfortable' ? 'success' : reach === 'tight' ? 'warning' : 'neutral'}
              size="sm"
            />
          ) : null}
        </View>
      </View>

      <Icon name="chevron-right" size={22} color="textMuted" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: HIT_TARGET + 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    paddingLeft: spacing.md,
    paddingRight: spacing.sm,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  badge: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
    gap: 2,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
  },
  title: {
    flex: 1,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
});
