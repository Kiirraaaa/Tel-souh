import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { HIT_TARGET, elevation, radius, useTheme, type ThemeColors } from '@/theme';

import { Icon, type IconName } from './Icon';

export type IconButtonProps = {
  icon: IconName;
  /** Read by screen readers — required because there is no visible text. */
  accessibilityLabel: string;
  onPress?: () => void;
  /** `floating` is a round button with a shadow, meant to sit on top of the map. */
  variant?: 'plain' | 'filled' | 'floating';
  color?: keyof ThemeColors;
  size?: number;
  disabled?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

export function IconButton({
  icon,
  accessibilityLabel,
  onPress,
  variant = 'plain',
  color,
  size = 22,
  disabled = false,
  testID,
  style,
}: IconButtonProps) {
  const { colors } = useTheme();
  const background =
    variant === 'filled'
      ? colors.surfaceAlt
      : variant === 'floating'
        ? colors.surface
        : 'transparent';

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      hitSlop={6}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        { backgroundColor: background, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 },
        variant === 'floating' && [
          styles.floating,
          { borderColor: colors.border },
          elevation(2, colors.shadow),
        ],
        style,
      ]}>
      <Icon
        name={icon}
        size={size}
        color={color ?? (variant === 'floating' ? 'primary' : 'text')}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    width: HIT_TARGET,
    height: HIT_TARGET,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floating: {
    width: 48,
    height: 48,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
