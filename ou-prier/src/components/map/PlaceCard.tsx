import { ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';

import { reachInfo, type Running } from '@/components/PlaceRow';
import {
  Button,
  Chip,
  Icon,
  IconButton,
  IconTile,
  InsetGroup,
  ListRow,
  RowDivider,
  Text,
} from '@/components/ui';
import { trustLevel, type PlaceWithDistance } from '@/features/places/logic';
import {
  TRUST_ICONS,
  TRUST_TONES,
  categoryKey,
  placeTitle,
  trustKey,
} from '@/features/places/presentation';
import type { Place } from '@/features/places/types';
import { useI18n } from '@/i18n';
import { controlHeights, radius, rounded, spacing, useMotion, useTheme } from '@/theme';

import { placeCardRows, type PlaceCardRow } from './place-card-logic';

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

export type PlaceCardDetailsProps = {
  place: Place;
  /** Room under the content, for what of the sheet is below the screen's edge (and the bars). */
  bottomPadding: number;
  style?: StyleProp<ViewStyle>;
};

/**
 * What Apple Maps shows next on its card, under the actions: the address, the opening hours and
 * the access notes (cut to three lines; the place page has them in full), from what the place
 * already holds. It scrolls on its own under the card, which stays the sheet's drag handle;
 * nothing at all when the place has none of them.
 */
export function PlaceCardDetails({ place, bottomPadding, style }: PlaceCardDetailsProps) {
  const motion = useMotion();
  const { t } = useI18n();
  const rows = placeCardRows(place);
  if (rows.length === 0) return null;

  return (
    <ScrollView
      key={place.id}
      style={style}
      contentContainerStyle={[styles.details, { paddingBottom: bottomPadding }]}
      testID="selected-info-scroll">
      <Animated.View entering={motion.entering()}>
        <InsetGroup testID="selected-info">
          {rows.map((row, index) => (
            <View key={row.kind}>
              {index > 0 ? <RowDivider /> : null}
              <DetailRow row={row} label={t(DETAIL_LABELS[row.kind])} />
            </View>
          ))}
        </InsetGroup>
      </Animated.View>
    </ScrollView>
  );
}

const DETAIL_LABELS = {
  address: 'place.address',
  hours: 'place.hours',
  notes: 'place.access',
} as const;

const DETAIL_ICONS = {
  address: 'map-marker',
  hours: 'clock-outline',
  notes: 'door-open',
} as const;

/** A row as on the place page (icon tile, value, small label); notes stop at three lines. */
function DetailRow({ row, label }: { row: PlaceCardRow; label: string }) {
  const testID = `selected-info-${row.kind}`;
  if (row.kind !== 'notes') {
    return (
      <ListRow icon={DETAIL_ICONS[row.kind]} title={row.value} subtitle={label} testID={testID} />
    );
  }
  // `ListRow` does not cut its title: the same layout, with a line limit.
  return (
    <View style={styles.detailRow} testID={testID}>
      <IconTile icon={DETAIL_ICONS.notes} />
      <View style={styles.detailTexts}>
        <Text variant="body" numberOfLines={3}>
          {row.value}
        </Text>
        <Text variant="subhead" color="textSecondary">
          {label}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  details: {
    paddingHorizontal: spacing.screen,
  },
  detailRow: {
    minHeight: controlHeights.rowWithSubtitle,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 11,
  },
  detailTexts: {
    flex: 1,
    gap: 1,
  },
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
