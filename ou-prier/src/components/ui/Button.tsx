import { ActivityIndicator, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { controlHeights, spacing, useTheme, type TextVariant, type ThemeColors } from '@/theme';

import { Icon, type IconName } from './Icon';
import { PressableScale } from './PressableScale';
import { Text } from './Text';

/**
 * Apple's button styles. `prominent` (filled with the tint: ONE per screen), `tinted` (tint on a
 * soft tinted background), `plain` (tint text only), `destructive` (red, tinted). The older
 * names stay as aliases: `primary` = prominent, `secondary` = tinted, `ghost` = plain,
 * `danger` = destructive.
 */
export type ButtonVariant =
  | 'prominent'
  | 'tinted'
  | 'plain'
  | 'destructive'
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'danger';

export type ButtonProps = {
  title: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  /** Capsule heights: `sm` 34 (still a 44 pt target), `md` 44, `lg` 50. */
  size?: 'sm' | 'md' | 'lg';
  icon?: IconName;
  disabled?: boolean;
  loading?: boolean;
  /** Stretch to the width of the parent. */
  fullWidth?: boolean;
  accessibilityHint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

type Style = 'prominent' | 'tinted' | 'plain' | 'destructive';

const STYLE_OF: Record<ButtonVariant, Style> = {
  prominent: 'prominent',
  primary: 'prominent',
  tinted: 'tinted',
  secondary: 'tinted',
  plain: 'plain',
  ghost: 'plain',
  destructive: 'destructive',
  danger: 'destructive',
};

type Palette = {
  bg: keyof ThemeColors | null;
  fg: keyof ThemeColors;
  pressed: keyof ThemeColors | null;
};

const PALETTES: Record<Style, Palette> = {
  prominent: { bg: 'primary', fg: 'onPrimary', pressed: 'primaryPressed' },
  tinted: { bg: 'primarySoft', fg: 'onPrimarySoft', pressed: null },
  plain: { bg: null, fg: 'primary', pressed: null },
  destructive: { bg: 'dangerSoft', fg: 'danger', pressed: null },
};

const SIZES = {
  sm: { height: controlHeights.sm, padding: spacing.md, icon: 16, text: 'subheadStrong' },
  md: { height: controlHeights.md, padding: spacing.lg, icon: 18, text: 'headline' },
  lg: { height: controlHeights.lg, padding: spacing.xl, icon: 20, text: 'headline' },
} as const satisfies Record<
  string,
  { height: number; padding: number; icon: number; text: TextVariant }
>;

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
  const kind = STYLE_OF[variant];
  const palette = PALETTES[kind];
  const metrics = SIZES[size];
  const inactive = disabled || loading;
  // Disabled buttons turn grey (as on iOS) rather than fading: no opacity fights the press dim.
  const fg: keyof ThemeColors = disabled ? 'textMuted' : palette.fg;
  const bg = disabled && palette.bg ? colors.fill : palette.bg ? colors[palette.bg] : 'transparent';
  const touchSlop = Math.max(0, (controlHeights.md - metrics.height) / 2);

  return (
    <PressableScale
      onPress={onPress}
      disabled={inactive}
      haptic={kind === 'prominent' ? 'tap' : undefined}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      hitSlop={touchSlop ? { top: touchSlop, bottom: touchSlop } : undefined}
      testID={testID}
      style={[
        styles.base,
        { minHeight: metrics.height, paddingHorizontal: metrics.padding, backgroundColor: bg },
        kind === 'plain' && styles.plain,
        fullWidth && styles.fullWidth,
        style,
      ]}
      pressedStyle={
        palette.pressed && !inactive ? { backgroundColor: colors[palette.pressed] } : undefined
      }>
      {loading ? (
        <ActivityIndicator color={colors[fg]} />
      ) : (
        <View style={styles.content}>
          {icon ? <Icon name={icon} size={metrics.icon} color={fg} weight="semibold" /> : null}
          <Text variant={metrics.text} color={fg} numberOfLines={1} maxFontSizeMultiplier={1.6}>
            {title}
          </Text>
        </View>
      )}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
    paddingVertical: spacing.xs,
  },
  plain: {
    paddingHorizontal: spacing.md,
  },
  fullWidth: {
    alignSelf: 'stretch',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
});
