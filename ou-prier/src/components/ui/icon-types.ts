import type MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';

import type { ThemeColors } from '@/theme';

/**
 * Icons are named with MaterialCommunityIcons names everywhere. On iPhone, `Icon.ios.tsx`
 * draws the matching SF Symbol instead (`sf-symbols.ts`).
 */
export type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

export type IconProps = {
  name: IconName;
  size?: number;
  /** A theme colour name. Defaults to the main text colour. */
  color?: keyof ThemeColors;
  /** Escape hatch for a literal colour (for example a marker colour computed elsewhere). */
  rawColor?: string;
  /** Stroke weight of the SF Symbol on iPhone; ignored elsewhere. */
  weight?: 'regular' | 'medium' | 'semibold' | 'bold';
};
