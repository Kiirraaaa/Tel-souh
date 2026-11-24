import { FadeIn, ReduceMotion, ZoomIn } from 'react-native-reanimated';

import { FADE_MS, springs } from '@/theme';

/**
 * A success mark arriving (the "I prayed here" check, the "report sent" symbol): it pops in
 * with the `bouncy` spring — the one celebratory motion of the app. Under Reduce Motion it
 * only fades in.
 */
export function celebrateEntering(reduceMotion: boolean) {
  if (reduceMotion) return FadeIn.duration(FADE_MS).reduceMotion(ReduceMotion.Never);
  const s = springs.bouncy;
  return ZoomIn.springify()
    .mass(s.mass)
    .stiffness(s.stiffness)
    .damping(s.damping)
    .reduceMotion(ReduceMotion.Never);
}
