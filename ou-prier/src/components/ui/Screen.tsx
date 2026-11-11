import { useCallback, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';

import { MAX_CONTENT_WIDTH, spacing, useTheme } from '@/theme';

export type ScreenProps = {
  children: ReactNode;
  /** Wrap the content in a vertical ScrollView (default) or lay it out in a plain View. */
  scroll?: boolean;
  /** Add the standard horizontal and vertical padding. Turn off for full-bleed content like the map. */
  padded?: boolean;
  /**
   * Safe-area edges to respect. The default suits a screen under a navigation header: sides
   * and bottom (so nothing ends up under the Android navigation bar or the iPhone home
   * indicator). Screens above the tab bar must leave out `bottom` — the tab bar already
   * accounts for it — and screens without a header add `top`.
   */
  edges?: readonly Edge[];
  /** Move the content up when the keyboard opens (forms). */
  keyboardAvoiding?: boolean;
  /** Pinned below the scrolling content, above the safe area (for a primary action). */
  footer?: ReactNode;
  testID?: string;
  contentStyle?: StyleProp<ViewStyle>;
};

const DEFAULT_EDGES: readonly Edge[] = ['left', 'right', 'bottom'];

/** Edges for a screen shown above the tab bar, which takes care of the bottom inset itself. */
export const TAB_SCREEN_EDGES: readonly Edge[] = ['left', 'right'];

/**
 * Keeps its content above the on-screen keyboard, on iOS and on Android.
 *
 * Android apps are now drawn edge to edge, so the system no longer shrinks the window when
 * the keyboard opens: the padding has to be added here on both platforms. React Native works
 * out the overlap from the view's position inside its parent, so it must be told how far the
 * view really is from the top of the window (navigation header, status bar) — measured here
 * rather than guessed, since that distance differs between devices and presentation styles.
 */
function AboveKeyboard({ children }: { children: ReactNode }) {
  const wrapper = useRef<ComponentRef<typeof View>>(null);
  const [offset, setOffset] = useState(0);
  const measure = useCallback(() => {
    wrapper.current?.measureInWindow((_x, y) => {
      if (Number.isFinite(y)) setOffset(Math.max(0, y));
    });
  }, []);

  // Browsers move the page themselves when their keyboard opens.
  if (Platform.OS === 'web') return <>{children}</>;

  return (
    <View ref={wrapper} style={styles.flex} onLayout={measure}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={offset}>
        {children}
      </KeyboardAvoidingView>
    </View>
  );
}

export function Screen({
  children,
  scroll = true,
  padded = true,
  edges = DEFAULT_EDGES,
  keyboardAvoiding = false,
  footer,
  testID,
  contentStyle,
}: ScreenProps) {
  const { colors } = useTheme();
  const inner = [styles.inner, padded && styles.padded, contentStyle];

  const body = scroll ? (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}>
      <View style={inner}>{children}</View>
    </ScrollView>
  ) : (
    <View style={[styles.flex, styles.centerColumn]}>
      <View style={[styles.flex, inner]}>{children}</View>
    </View>
  );

  const content = (
    <>
      {body}
      {footer ? (
        <View
          style={[
            styles.footer,
            { borderTopColor: colors.border, backgroundColor: colors.background },
          ]}>
          <View style={styles.footerInner}>{footer}</View>
        </View>
      ) : null}
    </>
  );

  return (
    <SafeAreaView
      edges={edges}
      style={[styles.flex, { backgroundColor: colors.background }]}
      testID={testID}>
      {keyboardAvoiding ? <AboveKeyboard>{content}</AboveKeyboard> : content}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  centerColumn: {
    alignItems: 'center',
  },
  scrollContent: {
    flexGrow: 1,
    alignItems: 'center',
  },
  inner: {
    width: '100%',
    maxWidth: MAX_CONTENT_WIDTH,
  },
  padded: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xxl,
    gap: spacing.lg,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  footerInner: {
    width: '100%',
    maxWidth: MAX_CONTENT_WIDTH,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
});
