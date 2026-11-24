import { useEffect, useState } from 'react';
import { Platform, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { Icon, ListRow, PressableScale, RowDivider, Text, type IconName } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import {
  EASE_OUT,
  HIT_TARGET,
  STATE_MS,
  controlHeights,
  spacing,
  springConfig,
  useReduceMotion,
  useTheme,
  type ThemeColors,
} from '@/theme';

export type Choice<T extends string> = {
  value: T;
  label: string;
  detail?: string;
  /** A shorter label for the row's trailing value, when `label` is long ("Automatique"). */
  short?: string;
};

export type ChoiceRowProps<T extends string> = {
  title: string;
  icon?: IconName;
  /** Colour of the icon tile (one per settings group, as in iOS Settings). */
  iconColor?: keyof ThemeColors;
  /** Explains the setting; shown above the choices when they are open. */
  hint?: string;
  choices: readonly Choice<T>[];
  value: T;
  onChange: (value: T) => void;
  testID?: string;
};

/** Where the choices' text starts: under the row title, after the icon tile. */
const TEXT_INSET = spacing.lg + controlHeights.iconTile + spacing.md;
/** How long the new check mark is seen before the list closes again. */
const CLOSE_AFTER_CHOICE_MS = 260;

/**
 * A setting with a list of choices that opens in place, under the row: the current value is
 * written on the right; tapping the row unfolds the options (a short height and opacity
 * animation, none under Reduce Motion), each with a check mark on the trailing side for the
 * current one, as in iOS selection lists. Choosing another moves the check mark with a
 * selection haptic, then the list folds back. Works the same on every platform and needs no
 * separate screen.
 */
export function ChoiceRow<T extends string>({
  title,
  icon,
  iconColor,
  hint,
  choices,
  value,
  onChange,
  testID,
}: ChoiceRowProps<T>) {
  const { colors } = useTheme();
  const reduceMotion = useReduceMotion();
  const [open, setOpen] = useState(false);
  // The options stay in the tree while they fold away, then leave it.
  const [rendered, setRendered] = useState(false);
  const [contentHeight, setContentHeight] = useState(0);
  const height = useSharedValue(0);
  const full = useSharedValue(0);
  const current = choices.find((choice) => choice.value === value);

  useEffect(() => {
    if (open) {
      if (contentHeight <= 0) return;
      height.set(
        reduceMotion ? contentHeight : withSpring(contentHeight, springConfig('micro', false)),
      );
      return;
    }
    if (reduceMotion) {
      // Folded at once (see `close`, which also takes the options out).
      height.set(0);
      return;
    }
    height.set(
      withSpring(0, springConfig('micro', false), (finished) => {
        if (finished) scheduleOnRN(setRendered, false);
      }),
    );
  }, [open, contentHeight, reduceMotion, height]);

  const foldStyle = useAnimatedStyle(() => ({
    height: height.get(),
    opacity: full.get() > 0 ? Math.min(1, height.get() / full.get()) : 0,
  }));

  const close = () => {
    setOpen(false);
    // Without the animation there is nothing to wait for.
    if (reduceMotion) setRendered(false);
  };

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    setRendered(true);
    setOpen(true);
  };

  const choose = (next: T) => {
    if (next !== value) {
      haptics.selection();
      onChange(next);
    }
    setTimeout(close, next === value ? 0 : CLOSE_AFTER_CHOICE_MS);
  };

  const onContentLayout = (event: LayoutChangeEvent) => {
    full.set(event.nativeEvent.layout.height);
    setContentHeight(event.nativeEvent.layout.height);
  };

  return (
    <View>
      <ListRow
        title={title}
        icon={icon}
        iconColor={iconColor}
        value={current?.short ?? current?.label}
        chevron={false}
        right={
          <View style={styles.right}>
            <Text
              variant="body"
              color={open ? 'primary' : 'textSecondary'}
              numberOfLines={1}
              style={styles.value}>
              {current?.short ?? current?.label}
            </Text>
            <Animated.View
              style={{
                transform: [{ rotate: open ? '180deg' : '0deg' }],
                transitionProperty: 'transform',
                transitionDuration: reduceMotion ? 0 : STATE_MS,
                transitionTimingFunction: EASE_OUT,
              }}>
              <Icon
                name="chevron-down"
                size={Platform.OS === 'ios' ? 14 : 20}
                color="textMuted"
                weight="semibold"
              />
            </Animated.View>
          </View>
        }
        onPress={toggle}
        testID={testID}
      />
      {rendered ? (
        <Animated.View style={[styles.fold, foldStyle]}>
          <View
            style={styles.foldContent}
            onLayout={onContentLayout}
            accessibilityRole="radiogroup"
            accessibilityLabel={title}>
            {hint ? (
              <Text variant="footnote" color="textSecondary" style={styles.hint}>
                {hint}
              </Text>
            ) : null}
            {choices.map((choice) => {
              const selected = choice.value === value;
              return (
                <View key={choice.value}>
                  <RowDivider />
                  <PressableScale
                    onPress={() => choose(choice.value)}
                    accessibilityRole="radio"
                    accessibilityLabel={
                      choice.detail ? `${choice.label}, ${choice.detail}` : choice.label
                    }
                    accessibilityState={{ selected, checked: selected }}
                    aria-checked={selected}
                    testID={testID ? `${testID}-${choice.value}` : undefined}
                    scale={false}
                    dim={false}
                    style={styles.choice}
                    pressedStyle={{ backgroundColor: colors.fillStrong }}>
                    <View style={styles.choiceTexts}>
                      <Text variant="body">{choice.label}</Text>
                      {choice.detail ? (
                        <Text variant="footnote" color="textSecondary">
                          {choice.detail}
                        </Text>
                      ) : null}
                    </View>
                    {/* The current choice carries a check mark, as in iOS selection lists. */}
                    <View
                      style={styles.check}
                      testID={selected && testID ? `${testID}-${choice.value}-check` : undefined}>
                      {selected ? (
                        <Icon name="check" size={20} color="primary" weight="semibold" />
                      ) : null}
                    </View>
                  </PressableScale>
                </View>
              );
            })}
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
    maxWidth: '58%',
  },
  value: {
    flexShrink: 1,
    textAlign: 'right',
  },
  fold: {
    overflow: 'hidden',
  },
  // Laid out at its natural height whatever the height of the fold, so it can be measured.
  foldContent: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  hint: {
    paddingLeft: TEXT_INSET,
    paddingRight: spacing.lg,
    paddingBottom: spacing.sm,
  },
  choice: {
    minHeight: HIT_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: TEXT_INSET,
    paddingRight: spacing.lg,
    paddingVertical: spacing.sm + 2,
  },
  choiceTexts: {
    flex: 1,
  },
  check: {
    width: 22,
    alignItems: 'center',
  },
});
