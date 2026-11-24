import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Animated, { LayoutAnimationConfig } from 'react-native-reanimated';

import { Icon, PressableScale, Text } from '@/components/ui';
import { EASE_OUT, STATE_MS, controlHeights, spacing, useMotion, useTheme } from '@/theme';

import { celebrateEntering } from './celebrate';

export type PrayedHereButtonProps = {
  confirmed: boolean;
  busy: boolean;
  label: string;
  onPress: () => void;
  testID?: string;
};

/**
 * "J'ai prié ici": a tinted capsule across the width. Once confirmed it turns into a filled
 * capsule with a check mark that pops in with the bouncy spring — only when the change
 * happens, not when the page opens on a place already confirmed. Tapping again takes the
 * confirmation back. The success haptic is played by the screen, when the server said yes.
 */
export function PrayedHereButton({
  confirmed,
  busy,
  label,
  onPress,
  testID,
}: PrayedHereButtonProps) {
  const { colors } = useTheme();
  const motion = useMotion();
  const fg = confirmed ? colors.onPrimary : colors.onPrimarySoft;

  return (
    <PressableScale
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: confirmed, busy, disabled: busy }}
      // The same state as ARIA attributes, which the web build understands.
      aria-selected={confirmed}
      aria-busy={busy}
      testID={testID}
      style={styles.pressable}>
      <Animated.View
        style={[
          styles.capsule,
          {
            backgroundColor: confirmed ? colors.primary : colors.primarySoft,
            transitionProperty: 'backgroundColor',
            transitionDuration: STATE_MS,
            transitionTimingFunction: EASE_OUT,
          },
        ]}>
        <View style={styles.glyph}>
          {/*
            The mark of a place already confirmed is simply there when the page opens: entering
            animations are skipped for what mounts with this wrapper, and only then. So the
            wrapper must stay mounted while the spinner replaces the mark — otherwise every
            answer from the server would count as a first render and the mark would never pop.
          */}
          <LayoutAnimationConfig skipEntering>
            {busy ? (
              <ActivityIndicator color={fg} />
            ) : confirmed ? (
              <Animated.View key="done" entering={celebrateEntering(motion.reduceMotion)}>
                <Icon name="check-circle" size={20} rawColor={fg} weight="semibold" />
              </Animated.View>
            ) : (
              <Icon name="hands-pray" size={20} rawColor={fg} />
            )}
          </LayoutAnimationConfig>
        </View>
        <Text
          variant="headline"
          numberOfLines={1}
          maxFontSizeMultiplier={1.6}
          style={{ color: fg }}>
          {label}
        </Text>
      </Animated.View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  pressable: {
    alignSelf: 'stretch',
    borderRadius: 999,
  },
  capsule: {
    minHeight: controlHeights.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    borderRadius: 999,
  },
  glyph: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
