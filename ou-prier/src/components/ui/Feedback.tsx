import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { radius, spacing, useTheme } from '@/theme';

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

/** An inline message that stays in the layout (not a toast). */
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
  const palette = {
    info: { bg: colors.primarySoft, fg: colors.onPrimarySoft },
    success: { bg: colors.successSoft, fg: colors.success },
    warning: { bg: colors.warningSoft, fg: colors.warning },
    danger: { bg: colors.dangerSoft, fg: colors.danger },
  }[tone];

  return (
    <View
      style={[styles.banner, { backgroundColor: palette.bg }]}
      accessibilityRole={tone === 'danger' || tone === 'warning' ? 'alert' : undefined}
      testID={testID}>
      <Icon name={icon ?? DEFAULT_ICONS[tone]} size={20} rawColor={palette.fg} />
      <View style={styles.bannerTexts}>
        {title ? (
          <Text variant="smallStrong" style={{ color: palette.fg }}>
            {title}
          </Text>
        ) : null}
        <Text variant="small" style={{ color: palette.fg }}>
          {message}
        </Text>
        {actionLabel && onAction ? (
          <Button
            title={actionLabel}
            onPress={onAction}
            variant="secondary"
            style={styles.bannerAction}
          />
        ) : null}
      </View>
    </View>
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

/** Centered placeholder for "nothing here yet" and error situations. */
export function EmptyState({
  icon,
  title,
  message,
  actionLabel,
  onAction,
  children,
  testID,
}: EmptyStateProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.empty} testID={testID}>
      <View style={[styles.emptyIcon, { backgroundColor: colors.primarySoft }]}>
        <Icon name={icon} size={30} color="onPrimarySoft" />
      </View>
      <Text variant="heading" align="center">
        {title}
      </Text>
      {message ? (
        <Text variant="small" color="textSecondary" align="center">
          {message}
        </Text>
      ) : null}
      {actionLabel && onAction ? (
        <Button title={actionLabel} onPress={onAction} style={styles.emptyAction} />
      ) : null}
      {children}
    </View>
  );
}

export function LoadingIndicator({ label }: { label?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.loading} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator color={colors.primary} />
      {label ? (
        <Text variant="small" color="textSecondary">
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
    padding: spacing.md,
    borderRadius: radius.md,
  },
  bannerTexts: {
    flex: 1,
    gap: spacing.xs,
  },
  bannerAction: {
    marginTop: spacing.sm,
  },
  empty: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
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
