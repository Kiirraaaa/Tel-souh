import { Pressable, StyleSheet, View } from 'react-native';

import { radius, spacing, useTheme } from '@/theme';

import { Icon, type IconName } from './Icon';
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

  const tones = {
    neutral: { bg: colors.surfaceAlt, fg: colors.textSecondary },
    primary: { bg: colors.primarySoft, fg: colors.onPrimarySoft },
    accent: { bg: colors.accentSoft, fg: colors.onAccentSoft },
    success: { bg: colors.successSoft, fg: colors.success },
    warning: { bg: colors.warningSoft, fg: colors.warning },
    danger: { bg: colors.dangerSoft, fg: colors.danger },
  } as const;

  const interactive = onPress != null;
  const palette = interactive
    ? selected
      ? { bg: colors.primary, fg: colors.onPrimary }
      : { bg: colors.surface, fg: colors.text }
    : tones[tone];

  const content = (
    <View style={styles.content}>
      {icon ? <Icon name={icon} size={size === 'sm' ? 14 : 16} rawColor={palette.fg} /> : null}
      <Text
        variant={size === 'sm' ? 'caption' : 'smallStrong'}
        style={{ color: palette.fg }}
        numberOfLines={1}>
        {label}
      </Text>
    </View>
  );

  const boxStyle = [
    styles.base,
    size === 'sm' && styles.small,
    {
      backgroundColor: palette.bg,
      borderColor: interactive && !selected ? colors.border : 'transparent',
    },
  ];

  if (!interactive) {
    return (
      <View style={boxStyle} testID={testID}>
        {content}
      </View>
    );
  }

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      hitSlop={4}
      testID={testID}
      style={({ pressed }) => [boxStyle, styles.interactive, pressed && styles.pressed]}>
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: radius.pill,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    alignSelf: 'flex-start',
  },
  small: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
  },
  interactive: {
    minHeight: 36,
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.7,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
});
