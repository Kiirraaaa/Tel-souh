import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { radius, rounded, spacing, useMotion, useTheme, type ThemeColors } from '@/theme';

import { Button } from './Button';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

export type BannerProps = {
  tone?: 'info' | 'success' | 'warning' | 'danger';
  title?: string;
  message: string;
  icon?: IconName;
  /** Optional single action shown under the message. */
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
};

const DEFAULT_ICONS = {
  info: 'information-outline',
  success: 'check-circle-outline',
  warning: 'alert-circle-outline',
  danger: 'alert-circle-outline',
} as const satisfies Record<string, IconName>;

/**
 * An inline status row that stays in the layout, near what it is about (iOS has no toasts).
 * It appears with a short fade and lift (a fade only under Reduce Motion).
 */
export function Banner({
  tone = 'info',
  title,
  message,
  icon,
  actionLabel,
  onAction,
  testID,
}: BannerProps) {
  const { colors } = useTheme();
  const motion = useMotion();
  const palette = (
    {
      info: { bg: 'primarySoft', fg: 'onPrimarySoft' },
      success: { bg: 'successSoft', fg: 'success' },
      warning: { bg: 'warningSoft', fg: 'warning' },
      danger: { bg: 'dangerSoft', fg: 'danger' },
    } as const satisfies Record<string, { bg: keyof ThemeColors; fg: keyof ThemeColors }>
  )[tone];

  return (
    <Animated.View
      entering={motion.entering()}
      style={[styles.banner, { backgroundColor: colors[palette.bg] }]}
      accessibilityRole={tone === 'danger' || tone === 'warning' ? 'alert' : undefined}
      testID={testID}>
      <Icon name={icon ?? DEFAULT_ICONS[tone]} size={20} color={palette.fg} />
      <View style={styles.bannerTexts}>
        {title ? (
          <Text variant="subheadStrong" color={palette.fg}>
            {title}
          </Text>
        ) : null}
        <Text variant="subhead" color={palette.fg}>
          {message}
        </Text>
        {actionLabel && onAction ? (
          <Button
            title={actionLabel}
            onPress={onAction}
            variant="plain"
            size="sm"
            style={styles.bannerAction}
          />
        ) : null}
      </View>
    </Animated.View>
  );
}

export type EmptyStateProps = {
  icon: IconName;
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
  children?: ReactNode;
  testID?: string;
};

/**
 * "Nothing here" and error placeholders, as iOS's ContentUnavailableView: a large symbol, a
 * short title, one secondary line, at most one tinted button.
 */
export function EmptyState({
  icon,
  title,
  message,
  actionLabel,
  onAction,
  children,
  testID,
}: EmptyStateProps) {
  return (
    <View style={styles.empty} testID={testID}>
      <View style={styles.emptyIcon}>
        <Icon name={icon} size={48} color="textSecondary" />
      </View>
      <Text variant="title3" align="center" accessibilityRole="header">
        {title}
      </Text>
      {message ? (
        <Text variant="body" color="textSecondary" align="center">
          {message}
        </Text>
      ) : null}
      {actionLabel && onAction ? (
        <Button
          title={actionLabel}
          onPress={onAction}
          variant="tinted"
          style={styles.emptyAction}
        />
      ) : null}
      {children}
    </View>
  );
}

/** A system spinner, only where there is no layout to show placeholders in. */
export function LoadingIndicator({ label }: { label?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.loading} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator color={colors.textSecondary} />
      {label ? (
        <Text variant="footnote" color="textSecondary">
          {label}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md + 2,
    ...rounded(radius.md),
  },
  bannerTexts: {
    flex: 1,
    gap: 2,
  },
  bannerAction: {
    // A plain button: its text lines up with the message above.
    marginLeft: -spacing.md,
    marginTop: spacing.xxs,
    marginBottom: -spacing.xs,
  },
  empty: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
  },
  emptyIcon: {
    marginBottom: spacing.xs,
  },
  emptyAction: {
    alignSelf: 'center',
    marginTop: spacing.md,
  },
  loading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.lg,
  },
});
