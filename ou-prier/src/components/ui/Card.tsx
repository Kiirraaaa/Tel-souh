import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ReactNode } from 'react';

import { radius, rounded, spacing, useTheme } from '@/theme';

import { PressableScale } from './PressableScale';

export type CardProps = {
  children: ReactNode;
  onPress?: () => void;
  /** Read by screen readers when the whole card is a button. */
  accessibilityLabel?: string;
  /** `alt` uses the nested-surface colour; the others a soft tint. */
  tone?: 'surface' | 'alt' | 'primary' | 'accent' | 'warning' | 'danger';
  padded?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * A surface on the screen background: no border, no shadow (the colour difference is enough,
 * as in iOS grouped lists). With `padded={false}` it holds rows edge to edge — prefer
 * `InsetGroup` for that.
 */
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
    padded ? styles.padded : styles.clip,
    { backgroundColor: backgrounds[tone] },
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
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      dim={false}
      style={boxStyle}>
      {children}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    ...rounded(radius.lg),
  },
  padded: {
    padding: spacing.lg,
  },
  // Rows inside keep their press highlight within the rounded corners.
  clip: {
    overflow: 'hidden',
  },
});
