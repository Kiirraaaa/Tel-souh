import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';

import { useTheme, type ThemeColors } from '@/theme';

/** Every icon in the app comes from one family so the visual language stays consistent. */
export type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

export type IconProps = {
  name: IconName;
  size?: number;
  /** A theme colour name. Defaults to the main text colour. */
  color?: keyof ThemeColors;
  /** Escape hatch for a literal colour (for example a marker colour computed elsewhere). */
  rawColor?: string;
};

export function Icon({ name, size = 22, color = 'text', rawColor }: IconProps) {
  const { colors } = useTheme();
  return (
    <MaterialCommunityIcons
      name={name}
      size={size}
      color={rawColor ?? colors[color]}
      // Icons are decorative: the surrounding control carries the accessible label.
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
}
