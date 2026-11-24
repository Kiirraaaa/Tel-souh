import { useEffect, useRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useI18n } from '@/i18n';
import { haptics } from '@/lib/haptics';
import { radius, useMotion, useTheme } from '@/theme';

import {
  COLLAPSED,
  FULL,
  GRABBER_AREA,
  adjustIndex,
  nextIndex,
  rubberBand,
  snapIndex,
  springNameFor,
  type SheetHeights,
  type SheetIndex,
} from './sheet-logic';

export type MapSheetProps = {
  /** Visible heights of the three detents (`sheetHeights`). */
  heights: SheetHeights;
  /** The detent the sheet rests at: React state, owned by the screen. */
  index: SheetIndex;
  onIndexChange: (index: SheetIndex) => void;
  /**
   * The visible height while it moves, on the UI thread: the screen hands it to the floating
   * buttons and the shade over the map. Written only by the sheet.
   */
  position: SharedValue<number>;
  /** The top of the sheet under the grabber; dragging it moves the sheet. */
  header: ReactNode;
  /** The rest of the sheet (a list that scrolls on its own). */
  children: ReactNode;
  testID?: string;
};

/**
 * The bottom sheet over the map, modelled on Apple Maps: three detents (collapsed, half,
 * full), dragged by its header 1:1 with rubber-banding past the ends, released towards the
 * detent the throw points to (spring presets `sheet` / `sheetFling`), and stepped by a tap on
 * the grabber — which is also its accessible "adjustable" control.
 *
 * Everything that moves runs on the UI thread through `position`; React only hears about the
 * detent it settles on. The list in `children` scrolls independently: only the header drags.
 */
export function MapSheet({
  heights,
  index,
  onIndexChange,
  position,
  header,
  children,
  testID,
}: MapSheetProps) {
  const { colors, scheme } = useTheme();
  const { t } = useI18n();
  const motion = useMotion();
  const [collapsed, half, full] = heights;

  /** The detent a drag just settled on: its animation is already running, keep it. */
  const settledByDrag = useRef<SheetIndex | null>(null);
  const shownIndex = useRef<SheetIndex | null>(null);
  const currentIndex = useRef(index);

  const sheetSpring = motion.spring('sheet');
  const flingSpring = motion.spring('sheetFling');
  // `motion.spring()` builds a new object on every call. The settle effect below reads the
  // latest one through this ref instead of depending on it: if it were a dependency, any
  // re-render of the screen while the sheet animates or is dragged would make it jump to its
  // detent. The ref is updated first (effects run in order).
  const settleSpring = useRef(sheetSpring);
  useEffect(() => {
    settleSpring.current = sheetSpring;
  });

  // Runs only when the detent or the heights change.
  useEffect(() => {
    currentIndex.current = index;
    const target = [collapsed, half, full][index];
    const indexChanged = shownIndex.current !== null && shownIndex.current !== index;
    const first = shownIndex.current === null;
    shownIndex.current = index;
    if (settledByDrag.current === index) {
      settledByDrag.current = null;
      return;
    }
    settledByDrag.current = null;
    // A new detent animates; new heights for the same detent (first layout, rotation) jump.
    if (indexChanged && !first) position.set(withSpring(target, settleSpring.current));
    else position.set(target);
  }, [index, collapsed, half, full, position]);

  const onDragEnd = (target: SheetIndex) => {
    if (target === currentIndex.current) return;
    haptics.snap();
    settledByDrag.current = target;
    onIndexChange(target);
  };

  /** Where the sheet was when the finger landed. */
  const start = useSharedValue(0);
  const pan = usePanGesture({
    activeOffsetY: [-10, 10],
    // A sideways swipe belongs to the row of filter chips.
    failOffsetX: [-14, 14],
    onBegin: () => {
      start.set(position.get());
    },
    onUpdate: (event) => {
      position.set(rubberBand(start.get() - event.translationY, collapsed, full));
    },
    onDeactivate: (event) => {
      const list: SheetHeights = [collapsed, half, full];
      const target = snapIndex(list, position.get(), event.velocityY);
      const base = springNameFor(event.velocityY) === 'sheetFling' ? flingSpring : sheetSpring;
      // The finger's speed carries on into the spring (height grows upwards).
      position.set(withSpring(list[target], { ...base, velocity: -event.velocityY }));
      scheduleOnRN(onDragEnd, target);
    },
  });

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: full - position.get() }],
  }));

  const stateLabel =
    index === COLLAPSED
      ? t('map.sheetCollapsed')
      : index === FULL
        ? t('map.sheetFull')
        : t('map.sheetHalf');

  return (
    <Animated.View
      testID={testID}
      style={[
        styles.sheet,
        {
          height: full,
          backgroundColor: colors.background,
          boxShadow:
            scheme === 'dark' ? '0 -1px 0 rgba(255,255,255,0.08)' : '0 -2px 16px rgba(0,0,0,0.12)',
        },
        sheetStyle,
      ]}>
      <GestureDetector gesture={pan}>
        <View>
          <Pressable
            onPress={() => onIndexChange(nextIndex(index))}
            accessibilityRole="adjustable"
            accessibilityLabel={t('map.sheet')}
            accessibilityHint={t('map.sheetHint')}
            aria-valuemin={0}
            aria-valuemax={2}
            aria-valuenow={index}
            aria-valuetext={stateLabel}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(event) => {
              const action = event.nativeEvent.actionName;
              if (action === 'increment' || action === 'decrement') {
                onIndexChange(adjustIndex(index, action));
              }
            }}
            testID={testID ? `${testID}-handle` : undefined}
            style={styles.handle}>
            <View style={[styles.grabber, { backgroundColor: colors.fillStrong }]} />
          </Pressable>
          {header}
        </View>
      </GestureDetector>
      <View
        style={styles.body}
        // Collapsed, the list is below the screen's edge: keep it from screen readers too.
        aria-hidden={index === COLLAPSED}>
        {children}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  handle: {
    height: GRABBER_AREA,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grabber: {
    width: 36,
    height: 5,
    borderRadius: 3,
  },
  body: {
    flex: 1,
  },
});
