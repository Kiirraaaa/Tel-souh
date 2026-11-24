import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { EASE_OUT, STATE_MS, controlHeights, spacing, typography, useTheme } from '@/theme';

import { Icon, type IconName } from './Icon';
import { PressableScale } from './PressableScale';
import { Text } from './Text';

export type ChipProps = {
  label: string;
  icon?: IconName;
  /** When `onPress` is set the chip is a toggle and `selected` drives its look. */
  selected?: boolean;
  onPress?: () => void;
  /** Colour family for read-only chips (badges). */
  tone?: 'neutral' | 'primary' | 'accent' | 'success' | 'warning' | 'danger';
  size?: 'sm' | 'md';
  testID?: string;
};

/**
 * A filter toggle (34 pt capsule; neutral fill at rest, tinted when selected, with a
 * selection haptic) or, without `onPress`, a small read-only badge.
 */
export function Chip({
  label,
  icon,
  selected = false,
  onPress,
  tone = 'neutral',
  size = 'md',
  testID,
}: ChipProps) {
  const { colors } = useTheme();

  if (onPress == null) {
    const tones = {
      neutral: { bg: colors.fill, fg: colors.textSecondary },
      primary: { bg: colors.primarySoft, fg: colors.onPrimarySoft },
      accent: { bg: colors.accentSoft, fg: colors.onAccentSoft },
      success: { bg: colors.successSoft, fg: colors.success },
      warning: { bg: colors.warningSoft, fg: colors.warning },
      danger: { bg: colors.dangerSoft, fg: colors.danger },
    } as const;
    const palette = tones[tone];
    const small = size === 'sm';
    return (
      <View
        style={[styles.badge, small && styles.badgeSmall, { backgroundColor: palette.bg }]}
        testID={testID}>
        {icon ? <Icon name={icon} size={small ? 12 : 14} rawColor={palette.fg} /> : null}
        <Text
          variant={small ? 'caption1Strong' : 'footnoteStrong'}
          style={{ color: palette.fg }}
          numberOfLines={1}>
          {label}
        </Text>
      </View>
    );
  }

  const bg = selected ? colors.primarySoft : colors.fill;
  const fg = selected ? colors.onPrimarySoft : colors.text;

  return (
    <PressableScale
      onPress={onPress}
      haptic="selection"
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      hitSlop={{ top: 5, bottom: 5, left: 2, right: 2 }}
      testID={testID}
      style={styles.toggle}>
      <Animated.View
        style={[
          styles.toggleFill,
          {
            backgroundColor: bg,
            transitionProperty: 'backgroundColor',
            transitionDuration: STATE_MS,
            transitionTimingFunction: EASE_OUT,
          },
        ]}>
        {icon ? <Icon name={icon} size={16} rawColor={fg} /> : null}
        <Animated.Text
          maxFontSizeMultiplier={1.6}
          numberOfLines={1}
          style={[
            typography.subheadStrong,
            {
              color: fg,
              transitionProperty: 'color',
              transitionDuration: STATE_MS,
              transitionTimingFunction: EASE_OUT,
            },
          ]}>
          {label}
        </Animated.Text>
      </Animated.View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    alignSelf: 'flex-start',
    borderRadius: 999,
    paddingHorizontal: spacing.md,
    paddingVertical: 4,
  },
  badgeSmall: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  toggle: {
    alignSelf: 'flex-start',
    borderRadius: 999,
  },
  toggleFill: {
    minHeight: controlHeights.chip,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
});
