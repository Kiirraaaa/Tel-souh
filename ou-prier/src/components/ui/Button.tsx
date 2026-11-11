import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { HIT_TARGET, radius, spacing, useTheme, type ThemeColors } from '@/theme';

import { Icon, type IconName } from './Icon';
import { Text } from './Text';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export type ButtonProps = {
  title: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: 'md' | 'lg';
  icon?: IconName;
  disabled?: boolean;
  loading?: boolean;
  /** Stretch to the width of the parent. */
  fullWidth?: boolean;
  accessibilityHint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

type Palette = {
  bg: keyof ThemeColors | null;
  fg: keyof ThemeColors;
  border: keyof ThemeColors | null;
  pressed: keyof ThemeColors;
};

const PALETTES: Record<ButtonVariant, Palette> = {
  primary: { bg: 'primary', fg: 'onPrimary', border: null, pressed: 'primaryPressed' },
  secondary: { bg: 'surface', fg: 'primary', border: 'border', pressed: 'surfaceAlt' },
  ghost: { bg: null, fg: 'primary', border: null, pressed: 'surfaceAlt' },
  danger: { bg: 'danger', fg: 'onDanger', border: null, pressed: 'danger' },
};

export function Button({
  title,
  onPress,
  variant = 'primary',
  size = 'md',
  icon,
  disabled = false,
  loading = false,
  fullWidth = false,
  accessibilityHint,
  testID,
  style,
}: ButtonProps) {
  const { colors } = useTheme();
  const palette = PALETTES[variant];
  const inactive = disabled || loading;

  return (
    <Pressable
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        size === 'lg' && styles.large,
        fullWidth && styles.fullWidth,
        {
          backgroundColor: pressed
            ? colors[palette.pressed]
            : palette.bg
              ? colors[palette.bg]
              : 'transparent',
          borderColor: palette.border ? colors[palette.border] : 'transparent',
          opacity: inactive ? 0.5 : pressed && variant === 'danger' ? 0.85 : 1,
        },
        style,
      ]}>
      {loading ? (
        <ActivityIndicator color={colors[palette.fg]} />
      ) : (
        <View style={styles.content}>
          {icon ? <Icon name={icon} size={size === 'lg' ? 22 : 20} color={palette.fg} /> : null}
          <Text
            variant={size === 'lg' ? 'bodyStrong' : 'smallStrong'}
            color={palette.fg}
            numberOfLines={1}>
            {title}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: HIT_TARGET,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  large: {
    minHeight: 52,
    paddingHorizontal: spacing.xl,
    borderRadius: radius.lg,
  },
  fullWidth: {
    alignSelf: 'stretch',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
});
