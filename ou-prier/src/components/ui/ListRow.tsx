import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { HIT_TARGET, spacing, useTheme, type ThemeColors } from '@/theme';

import { Icon, type IconName } from './Icon';
import { Text } from './Text';

export type ListRowProps = {
  title: string;
  subtitle?: string;
  icon?: IconName;
  iconColor?: keyof ThemeColors;
  /** Short text shown on the right (for example the current value of a setting). */
  value?: string;
  /** Custom content on the right; replaces `value` and the chevron. */
  right?: ReactNode;
  onPress?: () => void;
  /** Show a chevron on the right. Defaults to true when `onPress` is set. */
  chevron?: boolean;
  /** Colours the title to signal a destructive action. */
  destructive?: boolean;
  testID?: string;
};

/** One line of a settings-style list. Group several inside a `Card padded={false}`. */
export function ListRow({
  title,
  subtitle,
  icon,
  iconColor = 'primary',
  value,
  right,
  onPress,
  chevron,
  destructive = false,
  testID,
}: ListRowProps) {
  const showChevron = chevron ?? (onPress != null && right == null);

  const content = (
    <>
      {icon ? <Icon name={icon} size={22} color={destructive ? 'danger' : iconColor} /> : null}
      <View style={styles.texts}>
        <Text variant="body" color={destructive ? 'danger' : 'text'}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="small" color="textSecondary">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right ??
        (value ? (
          <Text variant="small" color="textSecondary" numberOfLines={1} style={styles.value}>
            {value}
          </Text>
        ) : null)}
      {showChevron ? <Icon name="chevron-right" size={22} color="textMuted" /> : null}
    </>
  );

  if (!onPress) {
    return (
      <View style={styles.row} testID={testID}>
        {content}
      </View>
    );
  }

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={value ? `${title}, ${value}` : title}
      accessibilityHint={subtitle}
      testID={testID}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      {content}
    </Pressable>
  );
}

export type SwitchRowProps = {
  title: string;
  subtitle?: string;
  icon?: IconName;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  testID?: string;
};

export function SwitchRow({
  title,
  subtitle,
  icon,
  value,
  onValueChange,
  disabled,
  testID,
}: SwitchRowProps) {
  const { colors } = useTheme();
  return (
    <ListRow
      title={title}
      subtitle={subtitle}
      icon={icon}
      right={
        <Switch
          value={value}
          onValueChange={onValueChange}
          disabled={disabled}
          accessibilityLabel={title}
          trackColor={{ false: colors.border, true: colors.primary }}
          testID={testID}
        />
      }
    />
  );
}

/** Thin separator between two rows of the same card. */
export function RowDivider() {
  const { colors } = useTheme();
  return <View style={[styles.divider, { backgroundColor: colors.border }]} />;
}

const styles = StyleSheet.create({
  row: {
    minHeight: HIT_TARGET + 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  pressed: {
    opacity: 0.6,
  },
  texts: {
    flex: 1,
    gap: 2,
  },
  value: {
    maxWidth: '45%',
    textAlign: 'right',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: spacing.lg,
  },
});
