import type { ReactNode } from 'react';
import { Platform, StyleSheet, Switch, View, type StyleProp, type ViewStyle } from 'react-native';

import { controlHeights, radius, rounded, spacing, useTheme, type ThemeColors } from '@/theme';

import { Icon, type IconName } from './Icon';
import { PressableScale } from './PressableScale';
import { Text } from './Text';

/** Where the text of a row starts when it has an icon tile: separators begin there. */
const ROW_PADDING = spacing.lg;
const TILE_GAP = spacing.md;
const TEXT_INSET_WITH_ICON = ROW_PADDING + controlHeights.iconTile + TILE_GAP;

/** The glyph colour that stays readable on each tile colour. */
const ON_TILE: Partial<Record<keyof ThemeColors, keyof ThemeColors>> = {
  primary: 'onPrimary',
  danger: 'onDanger',
};

export type ListRowProps = {
  title: string;
  subtitle?: string;
  icon?: IconName;
  /** Colour of the icon tile (or of the glyph with `iconStyle="plain"`). */
  iconColor?: keyof ThemeColors;
  /** `tile`: white glyph on a 30 pt coloured tile (Settings style, default). `plain`: glyph only. */
  iconStyle?: 'tile' | 'plain';
  /** Short text shown on the right (for example the current value of a setting). */
  value?: string;
  /** Custom content on the right; replaces `value` and the chevron. */
  right?: ReactNode;
  onPress?: () => void;
  /** Show a chevron on the right. Defaults to true when `onPress` is set. */
  chevron?: boolean;
  /** Colours the title to signal a destructive action. */
  destructive?: boolean;
  /** Shows a checkmark on the right (single-choice lists). */
  checked?: boolean;
  testID?: string;
};

/** A small coloured square with a white glyph, as in iOS Settings. */
export function IconTile({
  icon,
  color = 'primary',
}: {
  icon: IconName;
  color?: keyof ThemeColors;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.tile, { backgroundColor: colors[color] }]}>
      <Icon
        name={icon}
        size={18}
        color={ON_TILE[color]}
        rawColor={ON_TILE[color] ? undefined : '#FFFFFF'}
      />
    </View>
  );
}

/** One line of an inset group (`InsetGroup`): icon tile, title, optional subtitle and value, chevron. */
export function ListRow({
  title,
  subtitle,
  icon,
  iconColor = 'primary',
  iconStyle = 'tile',
  value,
  right,
  onPress,
  chevron,
  destructive = false,
  checked,
  testID,
}: ListRowProps) {
  const { colors } = useTheme();
  const showChevron = chevron ?? (onPress != null && right == null && checked == null);
  const tint: keyof ThemeColors = destructive ? 'danger' : iconColor;

  const content = (
    <>
      {icon ? (
        iconStyle === 'tile' ? (
          <IconTile icon={icon} color={tint} />
        ) : (
          <View style={styles.plainIcon}>
            <Icon name={icon} size={22} color={tint} />
          </View>
        )
      ) : null}
      <View style={styles.texts}>
        <Text variant="body" color={destructive ? 'danger' : 'text'}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="subhead" color="textSecondary">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right ??
        (value ? (
          <Text variant="body" color="textSecondary" numberOfLines={1} style={styles.value}>
            {value}
          </Text>
        ) : null)}
      {checked ? <Icon name="check" size={20} color="primary" weight="semibold" /> : null}
      {showChevron ? (
        <Icon
          name="chevron-right"
          size={Platform.OS === 'ios' ? 14 : 20}
          color="textMuted"
          weight="semibold"
        />
      ) : null}
    </>
  );

  const rowStyle = [styles.row, subtitle ? styles.rowTall : null];

  if (!onPress) {
    return (
      <View style={rowStyle} testID={testID}>
        {content}
      </View>
    );
  }

  return (
    <PressableScale
      onPress={onPress}
      // Rows highlight instead of shrinking, as in iOS lists.
      scale={false}
      dim={false}
      accessibilityRole="button"
      accessibilityLabel={value ? `${title}, ${value}` : title}
      accessibilityHint={subtitle}
      accessibilityState={checked != null ? { selected: checked } : undefined}
      testID={testID}
      style={rowStyle}
      pressedStyle={{ backgroundColor: colors.fillStrong }}>
      {content}
    </PressableScale>
  );
}

export type SwitchRowProps = {
  title: string;
  subtitle?: string;
  icon?: IconName;
  iconColor?: keyof ThemeColors;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  testID?: string;
};

/** A row with the native switch, tinted with the brand colour (it plays its own haptic). */
export function SwitchRow({
  title,
  subtitle,
  icon,
  iconColor,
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
      iconColor={iconColor}
      right={
        <Switch
          value={value}
          onValueChange={onValueChange}
          disabled={disabled}
          accessibilityLabel={title}
          trackColor={
            Platform.OS === 'ios'
              ? { true: colors.primary }
              : { true: colors.primary, false: colors.fillStrong }
          }
          thumbColor={Platform.OS === 'ios' ? undefined : '#FFFFFF'}
          {...(Platform.OS === 'web' ? { activeThumbColor: '#FFFFFF' } : null)}
          testID={testID}
        />
      }
    />
  );
}

/**
 * Hairline between two rows of the same group. It starts where the text starts: after the
 * icon tile (`inset="icon"`, default) or at the row padding (`inset="text"`).
 */
export function RowDivider({ inset = 'icon' }: { inset?: 'icon' | 'text' | 'none' }) {
  const { colors } = useTheme();
  const marginLeft = inset === 'icon' ? TEXT_INSET_WITH_ICON : inset === 'text' ? ROW_PADDING : 0;
  return <View style={[styles.divider, { backgroundColor: colors.separator, marginLeft }]} />;
}

/** Explanation shown above a group, in footnote style. */
export function SectionHeader({ title, testID }: { title: string; testID?: string }) {
  return (
    <Text
      variant="footnote"
      color="textSecondary"
      accessibilityRole="header"
      style={styles.header}
      testID={testID}>
      {title}
    </Text>
  );
}

/** Explanation shown under a group: what a setting does, what an action will change. */
export function SectionFooter({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <Text variant="footnote" color="textSecondary" style={styles.footer} testID={testID}>
      {children}
    </Text>
  );
}

export type InsetGroupProps = {
  children: ReactNode;
  header?: string;
  footer?: ReactNode;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * iOS inset grouped list: rows on a rounded surface that sits on the screen background, with
 * an optional header above and footer below. Put `ListRow`s inside, separated by `RowDivider`.
 */
export function InsetGroup({ children, header, footer, testID, style }: InsetGroupProps) {
  const { colors } = useTheme();
  return (
    <View testID={testID}>
      {header ? <SectionHeader title={header} /> : null}
      <View style={[styles.group, { backgroundColor: colors.surface }, style]}>{children}</View>
      {footer ? <SectionFooter>{footer}</SectionFooter> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: controlHeights.row,
    flexDirection: 'row',
    alignItems: 'center',
    gap: TILE_GAP,
    paddingHorizontal: ROW_PADDING,
    paddingVertical: 11,
  },
  rowTall: {
    minHeight: controlHeights.rowWithSubtitle,
  },
  tile: {
    width: controlHeights.iconTile,
    height: controlHeights.iconTile,
    ...rounded(7),
    alignItems: 'center',
    justifyContent: 'center',
  },
  plainIcon: {
    width: controlHeights.iconTile,
    alignItems: 'center',
  },
  texts: {
    flex: 1,
    gap: 1,
  },
  value: {
    maxWidth: '45%',
    textAlign: 'right',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  group: {
    ...rounded(radius.lg),
    overflow: 'hidden',
  },
  header: {
    paddingHorizontal: ROW_PADDING,
    paddingBottom: 6,
  },
  footer: {
    paddingHorizontal: ROW_PADDING,
    paddingTop: 6,
  },
});
