import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import Svg, { Circle, G, Line, Rect } from 'react-native-svg';

import { Text } from '@/components/ui';
import { useTheme } from '@/theme';

import { dialTicks, pointOnDial } from './qibla-logic';

const MINOR_TICK = 7;
const MAJOR_TICK = 14;
/** Room above the dial for the fixed index mark. */
const INDEX_ROOM = 14;
const MARKER_RADIUS = 11;
/** The square each cardinal letter is centred in, and its distance inside the ticks. */
const LETTER_BOX = 28;
const LETTER_GAP = 16;

export type DialLetters = { N: string; E: string; S: string; W: string };

export type QiblaDialProps = {
  /** Diameter of the dial. */
  size: number;
  /** Bearing of the qibla, degrees clockwise from true north. */
  qibla: number;
  /** Rotation of the dial in degrees (minus the unwrapped heading), animated on the UI thread. */
  rotation: SharedValue<number>;
  /** A compass drives the dial: the index mark at the top shows where the phone points. */
  live: boolean;
  /** The phone faces the qibla: marker, line and index turn green. */
  facing: boolean;
  letters: DialLetters;
  accessibilityLabel: string;
  testID?: string;
};

/**
 * The dial of Apple's Compass app, for the qibla: a tick every 5° (longer and brighter every
 * 30°), the cardinal letters with north in red, and the qibla as a marker on the rim joined to
 * the centre. The whole dial turns with the phone so that its north points north (a transform
 * driven by a shared value — no re-render per compass reading); the index mark above it stays
 * still and shows where the phone points.
 */
export function QiblaDial({
  size,
  qibla,
  rotation,
  live,
  facing,
  letters,
  accessibilityLabel,
  testID,
}: QiblaDialProps) {
  const { colors } = useTheme();
  const r = size / 2;
  const ticks = dialTicks({ radius: r, minorLength: MINOR_TICK, majorLength: MAJOR_TICK });
  const accent = facing ? colors.success : colors.primary;
  // The marker sits on the band of ticks, just inside the rim, right under the index mark.
  const markerDistance = r - MARKER_RADIUS - 1;

  const dialStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.get()}deg` }],
  }));

  const placed: { key: keyof DialLetters; degrees: number }[] = [
    { key: 'N', degrees: 0 },
    { key: 'E', degrees: 90 },
    { key: 'S', degrees: 180 },
    { key: 'W', degrees: 270 },
  ];

  return (
    <View
      style={{ width: size, height: size + INDEX_ROOM }}
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      testID={testID}>
      {live ? (
        <View
          style={[
            styles.index,
            { left: r - 1.5, backgroundColor: facing ? colors.success : colors.text },
          ]}
        />
      ) : null}
      <Animated.View style={[styles.dial, { width: size, height: size }, dialStyle]}>
        <Svg width={size} height={size}>
          {ticks.map((tick) => (
            <Line
              key={tick.degrees}
              x1={tick.from.x}
              y1={tick.from.y}
              x2={tick.to.x}
              y2={tick.to.y}
              stroke={tick.north ? colors.danger : tick.major ? colors.text : colors.textMuted}
              strokeWidth={tick.major ? 2 : 1}
              strokeLinecap="round"
            />
          ))}
          <G rotation={qibla} originX={r} originY={r}>
            <Line
              x1={r}
              y1={r}
              x2={r}
              y2={r - markerDistance + MARKER_RADIUS}
              stroke={accent}
              strokeWidth={2}
              strokeLinecap="round"
            />
            {/* Facing the qibla: a soft halo makes the change visible at a glance. */}
            {facing ? (
              <Circle
                cx={r}
                cy={r - markerDistance}
                r={MARKER_RADIUS + 6}
                fill={colors.successSoft}
              />
            ) : null}
            <Circle cx={r} cy={r - markerDistance} r={MARKER_RADIUS} fill={accent} />
            {/* A small cube for the Kaaba. */}
            <Rect
              x={r - 4}
              y={r - markerDistance - 4}
              width={8}
              height={8}
              rx={1.5}
              fill={colors.onPrimary}
            />
          </G>
          <Circle cx={r} cy={r} r={4} fill={accent} />
        </Svg>
        {placed.map(({ key, degrees }) => (
          <DialLetter
            key={key}
            letter={letters[key]}
            north={key === 'N'}
            at={pointOnDial(r, r, r - MAJOR_TICK - LETTER_GAP, degrees)}
            rotation={rotation}
          />
        ))}
      </Animated.View>
    </View>
  );
}

/**
 * A cardinal letter: carried round by the dial, but turned back by the same angle so that it
 * always reads upright, as on Apple's Compass.
 */
function DialLetter({
  letter,
  north,
  at,
  rotation,
}: {
  letter: string;
  north: boolean;
  at: { x: number; y: number };
  rotation: SharedValue<number>;
}) {
  const upright = useAnimatedStyle(() => ({
    transform: [{ rotate: `${-rotation.get()}deg` }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.letter, { left: at.x - LETTER_BOX / 2, top: at.y - LETTER_BOX / 2 }, upright]}>
      <Text variant="headline" color={north ? 'danger' : 'text'} maxFontSizeMultiplier={1.2}>
        {letter}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  index: {
    position: 'absolute',
    top: 0,
    width: 3,
    // From the top of the frame down to the rim: it points at the marker when aligned.
    height: INDEX_ROOM,
    borderRadius: 2,
    zIndex: 1,
  },
  dial: {
    position: 'absolute',
    top: INDEX_ROOM,
    left: 0,
  },
  letter: {
    position: 'absolute',
    width: LETTER_BOX,
    height: LETTER_BOX,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
