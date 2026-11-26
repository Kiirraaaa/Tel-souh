import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Icon, PressableScale, Text, type IconName } from '@/components/ui';
import { EASE_OUT, STATE_MS, radius, rounded, spacing, typography, useTheme } from '@/theme';

import { TILE_MIN_FONT_SCALE, tileLabelFit } from './tile-label-fit';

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
 *
 * Labels take two lines at most and never break inside a word, at any text size: each one's
 * size is capped from the width of its longest word (`tileLabelFit`), and on iOS a label that
 * would still need a third line shrinks a little instead of being cut. Tiles of a row share
 * the height of the tallest.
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
  // The width of a label, from the grid's (every tile has the same); 0 until it is laid out.
  const [labelWidth, setLabelWidth] = useState(0);
  return (
    <View
      style={[
        styles.grid,
        { backgroundColor: colors.surface, borderColor: invalid ? colors.danger : 'transparent' },
      ]}
      onLayout={(event) => {
        const width = labelWidthFor(event.nativeEvent.layout.width);
        setLabelWidth((current) => (Math.abs(current - width) < 0.5 ? current : width));
      }}
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}>
      {options.map((option) => {
        const on = option.value === selected;
        const fg = on ? colors.onPrimarySoft : colors.text;
        // Decided for the selected (semibold, wider) weight, so selecting never re-wraps it.
        const fit = tileLabelFit(option.label, labelWidth, LABEL.fontSize);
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
                maxFontSizeMultiplier={fit.maxFontSizeMultiplier}
                adjustsFontSizeToFit={Platform.OS === 'ios'}
                minimumFontScale={TILE_MIN_FONT_SCALE}
                style={[
                  { color: fg },
                  fit.sizeScale < 1 && {
                    fontSize: LABEL.fontSize * fit.sizeScale,
                    lineHeight: Math.round(LABEL.lineHeight * fit.sizeScale),
                  },
                ]}>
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
const BORDER = 1.5;
const TILE_PADDING_X = spacing.md;
const LABEL = typography.subheadStrong;

/** The width of a tile's label in a grid `gridWidth` wide: two tiles per row, minus paddings. */
function labelWidthFor(gridWidth: number): number {
  const inner = gridWidth - 2 * BORDER - PADDING;
  return Math.max(0, inner / 2 - PADDING - 2 * TILE_PADDING_X);
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: PADDING / 2,
    borderWidth: BORDER,
    ...rounded(radius.lg),
  },
  cell: {
    width: '50%',
    padding: PADDING / 2,
  },
  tile: {
    // As tall as the cell, which is as tall as the tallest tile of its row.
    flexGrow: 1,
    minHeight: 64,
    gap: spacing.xs,
    paddingHorizontal: TILE_PADDING_X,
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
