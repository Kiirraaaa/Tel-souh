import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedProps, useSharedValue, withSpring } from 'react-native-reanimated';
import Svg, { Circle, G } from 'react-native-svg';

import { springConfig, useReduceMotion, useTheme, type ThemeColors } from '@/theme';

import { percentOf } from './hero-logic';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export type PrayerRingProps = {
  /** 0…1: how much of the window has gone. */
  fraction: number;
  /** Colour of the progress (the tint, or `warning` when the window is nearly over). */
  tone: keyof ThemeColors;
  /** Read by screen readers with the percentage. */
  accessibilityLabel: string;
  size?: number;
  strokeWidth?: number;
  /** What sits inside the ring (name, countdown, end time). */
  children?: ReactNode;
  testID?: string;
};

/**
 * A thin progress ring, as in Apple's Clock timer: the track in the neutral fill, the progress
 * in the tint with round caps, starting at the top and going clockwise.
 *
 * Each time the screen comes into view the ring fills from zero to where it stands with the
 * `smooth` spring (no movement under Reduce Motion), then simply follows the time. The
 * animation runs on the UI thread (an animated `strokeDashoffset`).
 */
export function PrayerRing({
  fraction,
  tone,
  accessibilityLabel,
  size = 248,
  strokeWidth = 6,
  children,
  testID,
}: PrayerRingProps) {
  const { colors } = useTheme();
  const reduceMotion = useReduceMotion();
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const progress = useSharedValue(reduceMotion ? fraction : 0);
  // The value the focus animation must reach (read in the focus callback, not during render).
  const latest = useRef(fraction);

  useEffect(() => {
    latest.current = fraction;
    progress.set(reduceMotion ? fraction : withSpring(fraction, springConfig('smooth', false)));
  }, [fraction, reduceMotion, progress]);

  useFocusEffect(
    useCallback(() => {
      if (reduceMotion) {
        progress.set(latest.current);
        return;
      }
      progress.set(0);
      progress.set(withSpring(latest.current, springConfig('smooth', false)));
    }, [reduceMotion, progress]),
  );

  const animatedProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference * (1 - progress.get()),
  }));

  const centre = size / 2;
  return (
    <View style={{ width: size, height: size }} testID={testID}>
      <View
        style={StyleSheet.absoluteFill}
        role="progressbar"
        aria-label={accessibilityLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percentOf(fraction)}
        testID={testID ? `${testID}-progress` : undefined}>
        <Svg width={size} height={size}>
          <Circle
            cx={centre}
            cy={centre}
            r={radius}
            stroke={colors.fillStrong}
            strokeWidth={strokeWidth}
            fill="none"
          />
          {/* Rotated a quarter turn so that the progress starts at the top. */}
          <G rotation={-90} originX={centre} originY={centre}>
            <AnimatedCircle
              cx={centre}
              cy={centre}
              r={radius}
              stroke={colors[tone]}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={[circumference, circumference]}
              fill="none"
              animatedProps={animatedProps}
            />
          </G>
        </Svg>
      </View>
      <View style={styles.inside} pointerEvents="box-none">
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  inside: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
});
