import { StyleSheet, View } from 'react-native';

import {
  IconTile,
  SegmentedControl,
  Text,
  type IconName,
  type SegmentedOption,
} from '@/components/ui';
import { controlHeights, spacing, type ThemeColors } from '@/theme';

/** Where the text of a settings row starts, after its icon tile. */
const TEXT_INSET = controlHeights.iconTile + spacing.md;

export type SegmentedRowProps<T extends string> = {
  title: string;
  icon: IconName;
  iconColor?: keyof ThemeColors;
  /** A short explanation under the title. */
  hint?: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  testID?: string;
};

/**
 * A settings row for a choice among two or three short options: icon tile and title as in the
 * other rows, the segmented control under them, lined up with the title.
 */
export function SegmentedRow<T extends string>({
  title,
  icon,
  iconColor,
  hint,
  options,
  value,
  onChange,
  testID,
}: SegmentedRowProps<T>) {
  return (
    <View style={styles.row}>
      <View style={styles.top}>
        <IconTile icon={icon} color={iconColor} />
        <Text variant="body" style={styles.title}>
          {title}
        </Text>
      </View>
      <View style={styles.below}>
        {hint ? (
          <Text variant="footnote" color="textSecondary">
            {hint}
          </Text>
        ) : null}
        <SegmentedControl
          accessibilityLabel={title}
          options={options}
          value={value}
          onChange={onChange}
          testID={testID}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    paddingHorizontal: spacing.lg,
    paddingTop: 11,
    paddingBottom: spacing.md,
    gap: spacing.xs,
  },
  top: {
    minHeight: controlHeights.iconTile,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  title: {
    flex: 1,
  },
  below: {
    marginLeft: TEXT_INSET,
    gap: spacing.sm,
  },
});
