import { useMemo } from 'react';
import {
  cubicBezier,
  FadeIn,
  FadeInDown,
  FadeOut,
  ReduceMotion,
  type WithSpringConfig,
} from 'react-native-reanimated';

import { useReduceMotion } from './accessibility';

/**
 * Motion presets (spec §2.6, apple-reference §6). Springs, not curves: every movement uses one
 * of these, in Reanimated's physical form (mass, stiffness, damping), so a running animation
 * can be redirected and keeps its velocity.
 */

export type SpringPhysics = { mass: number; stiffness: number; damping: number };

/**
 * Apple's (duration, bounce) description of a spring → mass/stiffness/damping.
 * `stiffness = (2π/d)²·m`, `damping = 4π·(1−b)·m/d` (bounce ≥ 0), `4π·m/(d·(1+b))` (bounce < 0).
 */
export function springFromDuration(duration: number, bounce = 0, mass = 1): SpringPhysics {
  const stiffness = (2 * Math.PI) ** 2 * (mass / duration ** 2);
  const damping =
    bounce >= 0
      ? (4 * Math.PI * (1 - bounce) * mass) / duration
      : (4 * Math.PI * mass) / (duration * (1 + bounce));
  return { mass, stiffness: round1(stiffness), damping: round1(damping) };
}

/** Bounce of a spring: 0 is critically damped, higher values overshoot. */
export function springBounce({ mass, stiffness, damping }: SpringPhysics): number {
  return 1 - damping / (2 * Math.sqrt(stiffness * mass));
}

function round1(value: number) {
  return Math.round(value * 10) / 10;
}

/** The ready-to-use presets of apple-reference §6. */
export const springs = {
  /** 0.30 s, no bounce: chip selection, toggles, press-scale return. */
  micro: { mass: 1, stiffness: 438.6, damping: 41.9 },
  /** `.smooth` (0.5 s, no bounce): default for programmatic changes. */
  smooth: { mass: 1, stiffness: 157.9, damping: 25.1 },
  /** `.snappy` (0.5 s, bounce 0.15): marker grow, segmented thumb, button pop. */
  snappy: { mass: 1, stiffness: 157.9, damping: 21.4 },
  /** 0.45 s, no bounce: sheet detent change from a tap or a programmatic call. */
  sheet: { mass: 1, stiffness: 195.0, damping: 27.9 },
  /** 0.45 s, bounce 0.12: sheet released with momentum (|v| > 500 pt/s). */
  sheetFling: { mass: 1, stiffness: 195.0, damping: 24.6 },
  /** `.interactiveSpring` (0.15 s, 0.86): following a finger or a sensor. */
  interactive: { mass: 1, stiffness: 1754.6, damping: 72.0 },
  /** `.bouncy` (0.5 s, bounce 0.3): the "I prayed here" check only. */
  bouncy: { mass: 1, stiffness: 157.9, damping: 17.6 },
} as const satisfies Record<string, SpringPhysics>;

export type SpringName = keyof typeof springs;

/** Short fades (opacity, colour): 180 ms, ease-out. */
export const FADE_MS = 180;
/** Small state changes animated with CSS transitions (chip, segment, toggle-like states). */
export const STATE_MS = 200;
/** Apple-like ease-out for the few things that are not springs (fades, colour). Never ease-in. */
export const EASE_OUT = cubicBezier(0.23, 1, 0.32, 1);
/** Press feedback: scale and dim applied the moment a finger lands. */
export const PRESS_SCALE = 0.97;
export const PRESS_OPACITY = 0.7;
/** List rows arriving on first load: at most this many are staggered, this far apart. */
export const LIST_STAGGER_MS = 30;
export const LIST_STAGGER_MAX = 8;

/**
 * The spring to use, adjusted for Reduce Motion: no overshoot (damping raised to critical).
 * Tracking a finger or a sensor stays as it is — that is not decoration.
 */
export function springConfig(
  name: SpringName,
  reduceMotion: boolean,
  velocity?: number,
): WithSpringConfig {
  const base: SpringPhysics = springs[name];
  const tracking = name === 'interactive';
  const damping =
    reduceMotion && !tracking
      ? Math.max(base.damping, 2 * Math.sqrt(base.stiffness * base.mass))
      : base.damping;
  return {
    mass: base.mass,
    stiffness: base.stiffness,
    damping,
    ...(velocity != null ? { velocity } : {}),
    // We already adapted the curve ourselves; Reanimated must not skip it to the end.
    reduceMotion: ReduceMotion.Never,
  };
}

/**
 * Entering animation of the `index`-th row of a list on its first load: a short fade and lift,
 * staggered for the first rows only. Under Reduce Motion: a plain fade, no movement, no stagger.
 */
export function listEntering(index: number, reduceMotion: boolean) {
  if (reduceMotion) return FadeIn.duration(FADE_MS).reduceMotion(ReduceMotion.Never);
  const delay = Math.min(index, LIST_STAGGER_MAX) * LIST_STAGGER_MS;
  const s = springs.smooth;
  return FadeInDown.springify()
    .mass(s.mass)
    .stiffness(s.stiffness)
    .damping(s.damping)
    .delay(delay)
    .reduceMotion(ReduceMotion.Never);
}

/** Something appearing in place (a banner, an inline message). */
export function appearEntering(reduceMotion: boolean) {
  if (reduceMotion) return FadeIn.duration(FADE_MS).reduceMotion(ReduceMotion.Never);
  const s = springs.smooth;
  return FadeInDown.springify()
    .mass(s.mass)
    .stiffness(s.stiffness)
    .damping(s.damping)
    .reduceMotion(ReduceMotion.Never);
}

export function fadeExiting() {
  return FadeOut.duration(FADE_MS).reduceMotion(ReduceMotion.Never);
}

/**
 * Reduced-motion-aware motion settings for a component.
 *
 * `spring(name)` gives a `withSpring` config; `pressScale` is 1 under Reduce Motion (press
 * feedback is then a dim only); `entering`/`listEntering` are layout-animation builders.
 */
export function useMotion() {
  const reduceMotion = useReduceMotion();
  return useMemo(
    () => ({
      reduceMotion,
      spring: (name: SpringName, velocity?: number) => springConfig(name, reduceMotion, velocity),
      pressScale: reduceMotion ? 1 : PRESS_SCALE,
      entering: () => appearEntering(reduceMotion),
      listEntering: (index: number) => listEntering(index, reduceMotion),
      exiting: fadeExiting,
    }),
    [reduceMotion],
  );
}
