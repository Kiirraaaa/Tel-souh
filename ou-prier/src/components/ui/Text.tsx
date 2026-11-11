import { Text as RNText, type TextProps as RNTextProps } from 'react-native';

import { typography, useTheme, type TextVariant, type ThemeColors } from '@/theme';

export type TextProps = RNTextProps & {
  variant?: TextVariant;
  color?: keyof ThemeColors;
  align?: 'left' | 'center' | 'right';
};

export function Text({ variant = 'body', color = 'text', align, style, ...rest }: TextProps) {
  const { colors } = useTheme();
  return (
    <RNText
      style={[typography[variant], { color: colors[color] }, align && { textAlign: align }, style]}
      {...rest}
    />
  );
}
