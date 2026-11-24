import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { reachInfo, type Running } from '@/components/PlaceRow';
import { Button, Chip, Icon, IconButton, Text } from '@/components/ui';
import { trustLevel, type PlaceWithDistance } from '@/features/places/logic';
import {
  TRUST_ICONS,
  TRUST_TONES,
  categoryKey,
  placeTitle,
  trustKey,
} from '@/features/places/presentation';
import { useI18n } from '@/i18n';
import { radius, rounded, spacing, useMotion, useTheme } from '@/theme';

export type PlaceCardProps = {
  entry: PlaceWithDistance;
  running: Running | null;
  onDirections: () => void;
  onDetails: () => void;
  onShare: () => void;
  onClose: () => void;
  /** The link, when sharing copied it instead of opening a share sheet (browsers). */
  copiedLink?: string | null;
};

/**
 * The selected place, in place of the list in the map's sheet (Apple Maps' place card): what
 * it is and how far, how much to trust it, whether there is time to get there, then one
 * prominent action — directions — and the full page, sharing, and closing.
 */
export function PlaceCard({
  entry,
  running,
  onDirections,
  onDetails,
  onShare,
  onClose,
  copiedLink,
}: PlaceCardProps) {
  const { colors } = useTheme();
  const motion = useMotion();
  const { t, distance, duration } = useI18n();
  const { place, meters, walkMinutes } = entry;

  const title = placeTitle(place, t);
  const level = trustLevel(place);
  const meta = [
    place.name.trim() ? t(categoryKey(place.category)) : null,
    meters != null ? distance(meters) : null,
    walkMinutes != null ? t('map.walk', { duration: duration(Math.max(1, walkMinutes)) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const { reach, label: reachLabel } = reachInfo(walkMinutes, running, t);
  const reachTone = reach === 'comfortable' ? 'success' : reach === 'tight' ? 'warning' : null;

  return (
    <Animated.View
      key={place.id}
      entering={motion.entering()}
      style={styles.card}
      testID="selected-place">
      <View style={styles.header}>
        <View style={styles.titles}>
          <Text variant="title2" numberOfLines={2} accessibilityRole="header">
            {title}
          </Text>
          {meta ? (
            <Text variant="subhead" color="textSecondary" style={styles.tabular}>
              {meta}
            </Text>
          ) : null}
        </View>
        <IconButton
          icon="close"
          variant="filled"
          color="textSecondary"
          size={17}
          accessibilityLabel={t('map.closePlace')}
          onPress={onClose}
          testID="selected-close"
          style={styles.close}
        />
      </View>

      <View style={styles.chips}>
        <Chip label={t(trustKey(level))} icon={TRUST_ICONS[level]} tone={TRUST_TONES[level]} />
        {place.ownerConsent ? (
          <Chip label={t('trust.ownerConsent')} icon="handshake-outline" tone="primary" />
        ) : null}
      </View>

      {reachLabel ? (
        <View
          style={[
            styles.reach,
            {
              backgroundColor: reachTone ? colors[`${reachTone}Soft`] : colors.fill,
            },
          ]}
          accessible
          accessibilityLabel={reachLabel}>
          <Icon name="walk" size={18} color={reachTone ?? 'textSecondary'} />
          <Text variant="subheadStrong" color={reachTone ?? 'textSecondary'} style={styles.flex}>
            {reachLabel}
          </Text>
        </View>
      ) : null}

      <View style={styles.actions}>
        <Button
          title={t('place.directions')}
          icon="directions"
          variant="prominent"
          size="lg"
          onPress={onDirections}
          testID="selected-directions"
          style={styles.flex}
        />
        <Button
          title={t('map.placePage')}
          icon="information-outline"
          variant="tinted"
          size="lg"
          onPress={onDetails}
          testID="selected-details"
        />
        <IconButton
          icon="share-variant"
          variant="tinted"
          size={20}
          accessibilityLabel={t('place.share')}
          onPress={onShare}
          testID="selected-share"
          style={styles.share}
        />
      </View>

      {copiedLink ? (
        <Text variant="footnote" color="textSecondary" selectable testID="selected-copied">
          {t('map.linkCopied', { link: copiedLink })}
        </Text>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingHorizontal: spacing.screen,
    paddingTop: spacing.xs,
    paddingBottom: spacing.lg,
    gap: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
  },
  titles: {
    flex: 1,
    gap: 2,
  },
  close: {
    width: 30,
    height: 30,
    marginTop: 2,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  reach: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    ...rounded(radius.md),
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  share: {
    width: 50,
    height: 50,
  },
  flex: {
    flex: 1,
  },
});
