import { Text as RNText, type TextProps as RNTextProps } from 'react-native';

import {
  TITLE_MAX_FONT_SCALE,
  TITLE_VARIANTS,
  typography,
  useTheme,
  type TextVariant,
  type ThemeColors,
} from '@/theme';

export type TextProps = RNTextProps & {
  /**
   * Apple's text styles (`largeTitle` … `caption2`, `numeric`, `numericLarge`). The older names
   * (`display`, `title`, `heading`, `subheading`, `bodyStrong`, `small`, `smallStrong`,
   * `caption`) still work as aliases.
   */
  variant?: TextVariant;
  color?: keyof ThemeColors;
  align?: 'left' | 'center' | 'right';
};

/**
 * Text in the system font. It grows with the user's text size (Dynamic Type); titles grow
 * less than body text, as the system's own titles do.
 */
export function Text({
  variant = 'body',
  color = 'text',
  align,
  style,
  maxFontSizeMultiplier,
  ...rest
}: TextProps) {
  const { colors } = useTheme();
  return (
    <RNText
      maxFontSizeMultiplier={
        maxFontSizeMultiplier ?? (TITLE_VARIANTS.has(variant) ? TITLE_MAX_FONT_SCALE : undefined)
      }
      style={[typography[variant], { color: colors[color] }, align && { textAlign: align }, style]}
      {...rest}
    />
  );
}
