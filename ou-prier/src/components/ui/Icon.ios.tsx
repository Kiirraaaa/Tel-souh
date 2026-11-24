import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { SymbolView } from 'expo-symbols';

import { useTheme } from '@/theme';

import type { IconProps } from './icon-types';
import { sfSymbolFor } from './sf-symbols';

export type { IconName, IconProps } from './icon-types';

/**
 * iPhone: the SF Symbol that matches the MaterialCommunityIcons name (`sf-symbols.ts`), so
 * icons look like the rest of iOS. A name without a symbol — or a phone where the native
 * symbol view is missing — draws the MaterialCommunityIcons glyph instead.
 */
export function Icon({ name, size = 22, color = 'text', rawColor, weight = 'regular' }: IconProps) {
  const { colors } = useTheme();
  const tint = rawColor ?? colors[color];
  const fallback = (
    <MaterialCommunityIcons
      name={name}
      size={size}
      color={tint}
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
  const symbol = sfSymbolFor(name);
  if (!symbol) return fallback;
  return (
    <SymbolView
      name={symbol}
      size={size}
      tintColor={tint}
      weight={weight}
      fallback={fallback}
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
}
