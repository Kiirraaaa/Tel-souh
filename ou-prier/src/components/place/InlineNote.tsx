import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Icon, Text, type IconName } from '@/components/ui';
import { radius, rounded, spacing, useMotion, useTheme, type ThemeColors } from '@/theme';

import type { InlineTone } from './place-logic';

const PALETTES: Record<InlineTone, { bg: keyof ThemeColors; fg: keyof ThemeColors }> = {
  neutral: { bg: 'fill', fg: 'textSecondary' },
  info: { bg: 'primarySoft', fg: 'onPrimarySoft' },
  accent: { bg: 'accentSoft', fg: 'onAccentSoft' },
  success: { bg: 'successSoft', fg: 'success' },
  warning: { bg: 'warningSoft', fg: 'warning' },
  danger: { bg: 'dangerSoft', fg: 'danger' },
};

export type InlineNoteProps = {
  tone: InlineTone;
  icon: IconName;
  children: ReactNode;
  /** The first line in semibold (a status), the rest regular. */
  strong?: boolean;
  /** Read out as an alert when it appears (failures, warnings that change what to do). */
  alert?: boolean;
  testID?: string;
};

/**
 * A short tinted line with a symbol, inside the content, next to what it is about: a status,
 * a caution, the outcome of an action. No border, no title, no button — information only
 * (iOS has no toasts; apple-reference §8.13).
 */
export function InlineNote({ tone, icon, children, strong, alert, testID }: InlineNoteProps) {
  const { colors } = useTheme();
  const motion = useMotion();
  const palette = PALETTES[tone];
  return (
    <Animated.View
      entering={motion.entering()}
      style={[styles.row, { backgroundColor: colors[palette.bg] }]}
      accessible
      accessibilityRole={alert ? 'alert' : undefined}
      testID={testID}>
      <View style={styles.icon}>
        <Icon name={icon} size={18} color={palette.fg} weight="semibold" />
      </View>
      <Text variant={strong ? 'subheadStrong' : 'subhead'} color={palette.fg} style={styles.text}>
        {children}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm + 2,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    ...rounded(radius.md),
  },
  // Centres an 18 pt glyph on the 20 pt first line of the text.
  icon: {
    height: 20,
    justifyContent: 'center',
  },
  text: {
    flex: 1,
  },
});
