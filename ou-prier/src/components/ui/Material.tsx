import { BlurView } from 'expo-blur';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';

import { useReduceTransparency, useTheme } from '@/theme';

/** Read once: these do not change while the app runs. */
const CAN_GLASS = (() => {
  if (Platform.OS !== 'ios') return false;
  try {
    // Both checks: the second guards against iOS 26 betas whose glass API crashes.
    return isLiquidGlassAvailable() && isGlassEffectAPIAvailable();
  } catch {
    return false;
  }
})();

/** Which material `Material` draws right now: glass carries its own shadow; the others do not. */
export function useMaterialKind(): 'glass' | 'blur' | 'solid' {
  const reduceTransparency = useReduceTransparency();
  if (Platform.OS !== 'ios' || reduceTransparency) return 'solid';
  return CAN_GLASS ? 'glass' : 'blur';
}

export type MaterialProps = ViewProps & {
  /** Glass reacts to touches (floating buttons). Set once; it may not change after mount. */
  interactive?: boolean;
  /** Overrides the solid colour used where neither glass nor blur is available. */
  fallbackColor?: string;
};

/**
 * The control-layer material, for things that float over content ONLY: map buttons, the
 * prayer pill over the map, sticky bottom bars. Never on cards, rows or screen backgrounds,
 * and never inside another Material.
 *
 * iPhone with iOS 26+: Liquid Glass. Older iPhones: a system blur. Web, Android, and iPhones
 * with Reduce Transparency on: a solid colour (with a hairline under Reduce Transparency, as
 * the system does). Never give a Material — or any of its parents — an opacity below 1: the
 * glass would disappear.
 */
export function Material({ children, style, interactive, fallbackColor, ...rest }: MaterialProps) {
  const { colors, scheme } = useTheme();
  const reduceTransparency = useReduceTransparency();

  if (Platform.OS === 'ios' && !reduceTransparency) {
    if (CAN_GLASS) {
      return (
        <GlassView
          {...rest}
          style={style}
          glassEffectStyle="regular"
          colorScheme={scheme}
          isInteractive={interactive}>
          {children}
        </GlassView>
      );
    }
    return (
      <BlurView
        {...rest}
        style={[styles.clip, style]}
        intensity={80}
        tint={scheme === 'dark' ? 'systemChromeMaterialDark' : 'systemChromeMaterialLight'}>
        {children}
      </BlurView>
    );
  }

  return (
    <View
      {...rest}
      style={[
        { backgroundColor: fallbackColor ?? colors.materialFallback },
        reduceTransparency && {
          backgroundColor: colors.surface,
          borderColor: colors.separator,
          borderWidth: StyleSheet.hairlineWidth,
        },
        style,
      ]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  // A blur only follows rounded corners when it clips its content.
  clip: {
    overflow: 'hidden',
  },
});
