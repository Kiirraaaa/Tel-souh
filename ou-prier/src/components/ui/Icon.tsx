import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';

import { useTheme } from '@/theme';

import type { IconProps } from './icon-types';

export type { IconName, IconProps } from './icon-types';

/** Android and the web: MaterialCommunityIcons. iPhone: see `Icon.ios.tsx`. */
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
