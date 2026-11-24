import { ActivityIndicator, StyleSheet } from 'react-native';
import Animated from 'react-native-reanimated';

import { Material, Text, useMaterialKind } from '@/components/ui';
import { spacing, useMotion, useTheme } from '@/theme';

/**
 * One short line over the map about the map itself: places are loading, zoom in to see them,
 * or the base map does not load. Floats on the control layer, under the prayer pill.
 */
export function MapStatusPill({ message, busy }: { message: string; busy: boolean }) {
  const { colors, shadows } = useTheme();
  const motion = useMotion();
  const materialKind = useMaterialKind();
  return (
    <Animated.View
      entering={motion.entering()}
      exiting={motion.exiting()}
      style={[styles.shadow, materialKind !== 'glass' && shadows.floating]}
      accessibilityLiveRegion="polite"
      accessibilityRole="text"
      testID="map-status">
      <Material style={styles.pill}>
        {busy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
        <Text
          variant="footnoteStrong"
          color="textSecondary"
          numberOfLines={2}
          maxFontSizeMultiplier={1.4}
          style={styles.text}>
          {message}
        </Text>
      </Material>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  shadow: {
    borderRadius: 999,
    maxWidth: '100%',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 32,
    paddingHorizontal: spacing.md + 2,
    paddingVertical: spacing.xs + 2,
    borderRadius: 999,
  },
  text: {
    flexShrink: 1,
  },
});
