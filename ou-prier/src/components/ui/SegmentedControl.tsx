import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';

import { haptics } from '@/lib/haptics';
import { springConfig, spacing, useReduceMotion, useTheme } from '@/theme';

import { Text } from './Text';

export type SegmentedOption<T extends string> = { value: T; label: string };

export type SegmentedControlProps<T extends string> = {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Read by screen readers as the name of the group. */
  accessibilityLabel: string;
  testID?: string;
};

const PAD = 2;
const SEGMENT_HEIGHT = 32;

/**
 * A compact single choice among two to four options, drawn like iOS's segmented control: a
 * capsule track with a thumb that slides to the chosen segment (snappy spring) and a
 * selection haptic on change.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  testID,
}: SegmentedControlProps<T>) {
  const { colors, scheme } = useTheme();
  const reduceMotion = useReduceMotion();
  const [trackWidth, setTrackWidth] = useState(0);
  const offset = useSharedValue(0);
  const placed = useSharedValue(false);

  const count = Math.max(1, options.length);
  const segmentWidth = trackWidth > 0 ? (trackWidth - PAD * 2) / count : 0;
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const target = index * segmentWidth;

  // The thumb follows the value, whoever changed it (a tap here, a reset elsewhere).
  useEffect(() => {
    if (segmentWidth <= 0) return;
    offset.set(withSpring(target, springConfig('snappy', reduceMotion)));
  }, [target, segmentWidth, reduceMotion, offset]);

  const onLayout = (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    setTrackWidth(width);
    // First placement (and resizes) jump straight to the segment, without sliding.
    offset.set(index * ((width - PAD * 2) / count));
    placed.set(true);
  };

  const thumbStyle = useAnimatedStyle(() => ({
    opacity: placed.get() ? 1 : 0,
    transform: [{ translateX: offset.get() }],
  }));

  const select = (option: SegmentedOption<T>) => {
    if (option.value === value) return;
    haptics.selection();
    onChange(option.value);
  };

  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      onLayout={onLayout}
      style={[styles.track, { backgroundColor: colors.fill }]}
      testID={testID}>
      {segmentWidth > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            {
              width: segmentWidth,
              left: PAD,
              backgroundColor: colors.controlThumb,
              boxShadow:
                scheme === 'dark'
                  ? 'none'
                  : '0px 3px 8px rgba(0, 0, 0, 0.12), 0px 1px 1px rgba(0, 0, 0, 0.04)',
            },
            thumbStyle,
          ]}
        />
      ) : null}
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => select(option)}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ selected, checked: selected }}
            hitSlop={{ top: 6, bottom: 6 }}
            testID={testID ? `${testID}-${option.value}` : undefined}
            style={styles.segment}>
            <Text
              variant={selected ? 'subheadStrong' : 'subhead'}
              color="text"
              numberOfLines={1}
              align="center"
              maxFontSizeMultiplier={1.4}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    borderRadius: 999,
    padding: PAD,
  },
  thumb: {
    position: 'absolute',
    top: PAD,
    bottom: PAD,
    borderRadius: 999,
  },
  segment: {
    flex: 1,
    minHeight: SEGMENT_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
});
