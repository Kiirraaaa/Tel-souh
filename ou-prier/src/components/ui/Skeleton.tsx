import {
  StyleSheet,
  View,
  type DimensionValue,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated from 'react-native-reanimated';

import { radius, rounded, spacing, useMotion, useTheme } from '@/theme';

const PULSE = {
  from: { opacity: 1 },
  to: { opacity: 0.5 },
};

export type SkeletonProps = {
  width?: DimensionValue;
  height?: number;
  /** Corner radius; match the element it stands for (a capsule for text lines). */
  radius?: number;
  style?: StyleProp<ViewStyle>;
};

/**
 * A placeholder block shown where content is about to appear, in the real layout (no
 * spinner on a blank screen). It pulses gently; under Reduce Motion it stays still.
 * Hidden from screen readers: the container says what is loading.
 */
export function Skeleton({
  width = '100%',
  height = 14,
  radius: r = height / 2,
  style,
}: SkeletonProps) {
  const { colors } = useTheme();
  const { reduceMotion } = useMotion();
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { width, height, backgroundColor: colors.fillStrong },
        rounded(r),
        !reduceMotion && {
          animationName: PULSE,
          animationDuration: '1s',
          animationIterationCount: 'infinite',
          animationDirection: 'alternate',
          animationTimingFunction: 'ease-in-out',
        },
        style,
      ]}
    />
  );
}

/** A list row being loaded: a round badge and two lines of text, the size of a `PlaceRow`. */
export function SkeletonRow({ testID }: { testID?: string }) {
  return (
    <View style={styles.row} testID={testID}>
      <Skeleton width={40} height={40} radius={radius.pill} />
      <View style={styles.lines}>
        <Skeleton width="62%" height={14} />
        <Skeleton width="38%" height={12} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  lines: {
    flex: 1,
    gap: spacing.sm,
  },
});
