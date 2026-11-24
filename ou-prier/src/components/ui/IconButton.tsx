import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { HIT_TARGET, useTheme, type ThemeColors } from '@/theme';

import { Icon, type IconName } from './Icon';
import { Material, useMaterialKind } from './Material';
import { PressableScale } from './PressableScale';

export type IconButtonProps = {
  icon: IconName;
  /** Read by screen readers — required because there is no visible text. */
  accessibilityLabel: string;
  onPress?: () => void;
  /**
   * `plain`: glyph only. `filled`: neutral fill. `tinted`: soft brand tint. `floating`: a 48 pt
   * glass circle with a soft shadow, for controls that sit on top of the map.
   */
  variant?: 'plain' | 'filled' | 'tinted' | 'floating';
  color?: keyof ThemeColors;
  size?: number;
  disabled?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

const FLOATING_SIZE = 48;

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
  const { colors, shadows } = useTheme();
  const materialKind = useMaterialKind();
  const glyphColor: keyof ThemeColors = disabled
    ? 'textMuted'
    : (color ?? (variant === 'tinted' ? 'onPrimarySoft' : 'text'));
  const glyph = <Icon name={icon} size={size} color={glyphColor} weight="medium" />;

  if (variant === 'floating') {
    return (
      <PressableScale
        onPress={onPress}
        disabled={disabled}
        // Glass disappears under an opacity below 1: floating buttons only shrink.
        dim={false}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled }}
        testID={testID}
        style={[
          styles.floating,
          // Liquid Glass draws its own shadow; blur and solid fallbacks get a soft one.
          materialKind !== 'glass' && shadows.floating,
          style,
        ]}>
        <Material interactive style={styles.floatingMaterial}>
          {glyph}
        </Material>
      </PressableScale>
    );
  }

  const background =
    variant === 'filled' ? colors.fill : variant === 'tinted' ? colors.primarySoft : 'transparent';

  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      hitSlop={6}
      testID={testID}
      style={[styles.base, { backgroundColor: background }, style]}>
      <View style={styles.center}>{glyph}</View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    width: HIT_TARGET,
    height: HIT_TARGET,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  floating: {
    width: FLOATING_SIZE,
    height: FLOATING_SIZE,
    borderRadius: 999,
  },
  floatingMaterial: {
    flex: 1,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
