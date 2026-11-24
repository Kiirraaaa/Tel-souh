import { useState, type ReactNode } from 'react';
import {
  Pressable,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { haptics } from '@/lib/haptics';
import { PRESS_OPACITY, useMotion } from '@/theme';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export type PressableScaleProps = Omit<PressableProps, 'style' | 'children'> & {
  children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
  style?: StyleProp<ViewStyle>;
  /** Extra style while a finger is down (for example a darker background). */
  pressedStyle?: StyleProp<ViewStyle>;
  /** Shrink on press (default). Rows that fill the width set this to false and only highlight. */
  scale?: boolean;
  /**
   * Dim on press (default). Turn it off for anything that holds a `Material`: glass disappears
   * under an opacity below 1.
   */
  dim?: boolean;
  /** A haptic played when the press is confirmed (prominent buttons, selections). */
  haptic?: 'tap' | 'selection';
};

/**
 * Press feedback the way iOS does it: the moment a finger lands, the control shrinks to 0.97
 * and dims; on release it springs back (`micro` spring). Used by buttons, chips, rows that
 * navigate and floating controls. Under Reduce Motion it only dims.
 */
export function PressableScale({
  children,
  style,
  pressedStyle,
  scale = true,
  dim = true,
  haptic,
  onPressIn,
  onPressOut,
  onPress,
  disabled,
  ...rest
}: PressableScaleProps) {
  const motion = useMotion();
  const [pressed, setPressed] = useState(false);
  const progress = useSharedValue(0);
  const targetScale = scale ? motion.pressScale : 1;
  const targetOpacity = dim ? PRESS_OPACITY : 1;
  const releaseSpring = motion.spring('micro');

  const animatedStyle = useAnimatedStyle(() => {
    const p = progress.get();
    return {
      opacity: 1 - (1 - targetOpacity) * p,
      transform: [{ scale: 1 - (1 - targetScale) * p }],
    };
  });

  const handlePressIn = (event: GestureResponderEvent) => {
    progress.set(withTiming(1, { duration: 80 }));
    setPressed(true);
    onPressIn?.(event);
  };
  const handlePressOut = (event: GestureResponderEvent) => {
    progress.set(withSpring(0, releaseSpring));
    setPressed(false);
    onPressOut?.(event);
  };
  const handlePress = (event: GestureResponderEvent) => {
    if (haptic) haptics[haptic]();
    onPress?.(event);
  };

  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      onPress={onPress ? handlePress : undefined}
      style={[style, pressed && pressedStyle, animatedStyle]}>
      {typeof children === 'function' ? children({ pressed }) : children}
    </AnimatedPressable>
  );
}
