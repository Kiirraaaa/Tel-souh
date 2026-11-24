import { StyleSheet, View } from 'react-native';

import { Skeleton } from '@/components/ui';
import { controlHeights, radius, rounded, spacing, useTheme } from '@/theme';

/**
 * The place page while it loads, in its real layout: the name, the line under it, the trust
 * chips, the small map, and two groups of rows. No spinner on a blank page.
 */
export function PlaceSkeleton({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <View
      style={styles.page}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      testID="place-loading">
      <View style={styles.titles}>
        <Skeleton width="72%" height={28} radius={radius.xs} />
        <Skeleton width="48%" height={14} />
      </View>
      <View style={styles.chips}>
        <Skeleton width={128} height={26} />
        <Skeleton width={96} height={26} />
      </View>
      <Skeleton height={180} radius={radius.lg} />
      <Skeleton height={controlHeights.lg} radius={radius.pill} />
      {[3, 2].map((rows, group) => (
        <View key={group} style={[styles.group, { backgroundColor: colors.surface }]}>
          {Array.from({ length: rows }, (_, row) => (
            <View key={row} style={styles.row}>
              <Skeleton
                width={controlHeights.iconTile}
                height={controlHeights.iconTile}
                radius={7}
              />
              <Skeleton width={row % 2 ? '44%' : '64%'} height={14} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    gap: spacing.lg,
  },
  titles: {
    gap: spacing.sm + 2,
    paddingTop: spacing.xs,
  },
  chips: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  group: {
    ...rounded(radius.lg),
    paddingVertical: spacing.xs,
  },
  row: {
    minHeight: controlHeights.row + 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
  },
});
