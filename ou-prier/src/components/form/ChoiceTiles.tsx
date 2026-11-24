import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Icon, PressableScale, Text, type IconName } from '@/components/ui';
import { EASE_OUT, STATE_MS, radius, rounded, spacing, useTheme } from '@/theme';

export type ChoiceTile<T extends string> = { value: T; label: string; icon: IconName };

export type ChoiceTilesProps<T extends string> = {
  options: ChoiceTile<T>[];
  selected: T | null;
  onSelect: (value: T) => void;
  /** Read by screen readers for the whole set. */
  accessibilityLabel: string;
  /** Each tile gets `${testIDPrefix}${value}`. */
  testIDPrefix: string;
  invalid?: boolean;
};

/**
 * A single choice shown as a grid of tiles (symbol + label), two per row. Exactly one is
 * selected: tint background, tint label and a check mark. A selection haptic on change.
 */
export function ChoiceTiles<T extends string>({
  options,
  selected,
  onSelect,
  accessibilityLabel,
  testIDPrefix,
  invalid = false,
}: ChoiceTilesProps<T>) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.grid,
        { backgroundColor: colors.surface, borderColor: invalid ? colors.danger : 'transparent' },
      ]}
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}>
      {options.map((option) => {
        const on = option.value === selected;
        const fg = on ? colors.onPrimarySoft : colors.text;
        return (
          <PressableScale
            key={option.value}
            onPress={() => {
              if (!on) onSelect(option.value);
            }}
            haptic={on ? undefined : 'selection'}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: on, selected: on }}
            aria-checked={on}
            testID={`${testIDPrefix}${option.value}`}
            style={styles.cell}>
            <Animated.View
              style={[
                styles.tile,
                {
                  backgroundColor: on ? colors.primarySoft : colors.fill,
                  transitionProperty: 'backgroundColor',
                  transitionDuration: STATE_MS,
                  transitionTimingFunction: EASE_OUT,
                },
              ]}>
              <View style={styles.top}>
                <Icon
                  name={option.icon}
                  size={22}
                  rawColor={on ? colors.onPrimarySoft : colors.textSecondary}
                />
                {on ? (
                  <Icon name="check-circle" size={18} color="primary" weight="semibold" />
                ) : null}
              </View>
              <Text
                variant={on ? 'subheadStrong' : 'subhead'}
                numberOfLines={2}
                maxFontSizeMultiplier={1.6}
                style={{ color: fg }}>
                {option.label}
              </Text>
            </Animated.View>
          </PressableScale>
        );
      })}
    </View>
  );
}

const PADDING = spacing.sm;

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: PADDING / 2,
    borderWidth: 1.5,
    ...rounded(radius.lg),
  },
  cell: {
    width: '50%',
    padding: PADDING / 2,
  },
  tile: {
    minHeight: 64,
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    // Concentric with the group: its radius minus the padding around the tile.
    ...rounded(radius.lg - PADDING),
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});
