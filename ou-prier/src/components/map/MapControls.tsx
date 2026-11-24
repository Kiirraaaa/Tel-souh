import { StyleSheet, type LayoutChangeEvent } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { IconButton } from '@/components/ui';
import { spacing } from '@/theme';

import { controlsOffset, controlsVisibility, type SheetHeights } from './sheet-logic';

/** What the buttons need to know to keep out of the sheet's way (phones only). */
export type ControlsSheetLink = {
  position: SharedValue<number>;
  heights: SheetHeights;
  /** Height of the map screen. */
  screenHeight: number;
  /** Where the column of buttons ends, measured from the top of the screen. */
  controlsBottom: number;
  /** How far up the buttons may go (they stay under the status bar). */
  maxLift: number;
  /** True when the sheet rests at full height: the buttons are gone and inert. */
  hidden: boolean;
};

const GAP_ABOVE_SHEET = spacing.md;

/**
 * The two round floating buttons at the top trailing edge of the map: locate, and add a
 * place. On a phone they move up with the sheet only when it would otherwise cover them (up
 * to half height), and disappear on the way to full height — Apple never lets glass sit on
 * glass. All of that is computed on the UI thread from the sheet's position.
 */
export function MapControls({
  sheet,
  locateLabel,
  addLabel,
  onLocate,
  onAdd,
  onLayout,
}: {
  sheet: ControlsSheetLink | null;
  locateLabel: string;
  addLabel: string;
  onLocate: () => void;
  onAdd: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const position = sheet?.position;
  const heights = sheet?.heights;
  const screenHeight = sheet?.screenHeight ?? 0;
  const controlsBottom = sheet?.controlsBottom ?? 0;
  const maxLift = sheet?.maxLift ?? 0;

  const followStyle = useAnimatedStyle(() => {
    if (!position || !heights) return { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] };
    const height = position.get();
    const visible = controlsVisibility(height, heights);
    const lift = controlsOffset(
      height,
      heights,
      screenHeight,
      controlsBottom,
      GAP_ABOVE_SHEET,
      maxLift,
    );
    // Glass vanishes under any opacity below 1, so the buttons first shrink a little and only
    // fade at the very end of their way out.
    return {
      opacity: Math.min(1, visible * 2.5),
      transform: [{ translateY: lift }, { scale: 0.85 + 0.15 * visible }],
    };
  });

  const hidden = sheet?.hidden ?? false;

  return (
    <Animated.View
      onLayout={onLayout}
      pointerEvents={hidden ? 'none' : 'box-none'}
      aria-hidden={hidden}
      testID="map-controls"
      style={[styles.column, followStyle]}>
      <IconButton
        icon="crosshairs-gps"
        variant="floating"
        accessibilityLabel={locateLabel}
        onPress={onLocate}
        testID="locate"
      />
      <IconButton
        icon="plus"
        variant="floating"
        size={24}
        accessibilityLabel={addLabel}
        onPress={onAdd}
        testID="add-place"
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  column: {
    gap: spacing.md,
    alignItems: 'center',
  },
});
