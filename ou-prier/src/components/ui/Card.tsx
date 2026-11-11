import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ReactNode } from 'react';

import { radius, spacing, useTheme } from '@/theme';

export type CardProps = {
  children: ReactNode;
  onPress?: () => void;
  /** Read by screen readers when the whole card is a button. */
  accessibilityLabel?: string;
  /** `alt` uses the tinted background for a quieter, nested look. */
  tone?: 'surface' | 'alt' | 'primary' | 'accent' | 'warning' | 'danger';
  padded?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

export function Card({
  children,
  onPress,
  accessibilityLabel,
  tone = 'surface',
  padded = true,
  testID,
  style,
}: CardProps) {
  const { colors } = useTheme();
  const backgrounds = {
    surface: colors.surface,
    alt: colors.surfaceAlt,
    primary: colors.primarySoft,
    accent: colors.accentSoft,
    warning: colors.warningSoft,
    danger: colors.dangerSoft,
  } as const;

  const boxStyle = [
    styles.base,
    padded && styles.padded,
    {
      backgroundColor: backgrounds[tone],
      borderColor: tone === 'surface' ? colors.border : 'transparent',
    },
    style,
  ];

  if (!onPress) {
    return (
      <View style={boxStyle} testID={testID}>
        {children}
      </View>
    );
  }

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      style={({ pressed }) => [boxStyle, pressed && styles.pressed]}>
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  padded: {
    padding: spacing.lg,
  },
  pressed: {
    opacity: 0.75,
  },
});
