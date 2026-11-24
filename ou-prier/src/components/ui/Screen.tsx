import { useState, type ReactNode } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {
  KeyboardAvoidingView,
  KeyboardAwareScrollView,
  KeyboardStickyView,
} from 'react-native-keyboard-controller';
import { SafeAreaView, useSafeAreaInsets, type Edge } from 'react-native-safe-area-context';

import { MAX_CONTENT_WIDTH, spacing, useTheme } from '@/theme';

import { Material, useMaterialKind } from './Material';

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
  /** Keep the focused field and the footer above the keyboard (forms). */
  keyboardAvoiding?: boolean;
  /**
   * Pinned at the bottom over the scrolling content, in a translucent material bar (for a
   * primary action). It rides on top of the keyboard when one is open.
   */
  footer?: ReactNode;
  testID?: string;
  contentStyle?: StyleProp<ViewStyle>;
};

const DEFAULT_EDGES: readonly Edge[] = ['left', 'right', 'bottom'];

/** Edges for a screen shown above the tab bar, which takes care of the bottom inset itself. */
export const TAB_SCREEN_EDGES: readonly Edge[] = ['left', 'right'];

/** Space kept between the focused field and the top of the keyboard (or of the footer). */
const KEYBOARD_GAP = spacing.xl;

// Browsers move the page themselves when their keyboard opens: the web keeps plain views.
const NATIVE_KEYBOARD = Platform.OS !== 'web';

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
  const insets = useSafeAreaInsets();
  const materialKind = useMaterialKind();
  const [footerHeight, setFooterHeight] = useState(0);
  const inner = [styles.inner, padded && styles.padded, contentStyle];

  // With a footer, the bar itself covers the bottom safe area (its material runs to the edge
  // of the screen) and the content scrolls underneath it.
  const footerOwnsBottom = footer != null && edges.includes('bottom');
  const safeEdges = footerOwnsBottom ? edges.filter((edge) => edge !== 'bottom') : edges;
  const bottomInset = footerOwnsBottom ? insets.bottom : 0;
  const scrollContent = [styles.scrollContent, footer ? { paddingBottom: footerHeight } : null];
  const keyboardAware = keyboardAvoiding && NATIVE_KEYBOARD;
  // Content that does not scroll (a full-screen map) simply stops above the bar: the bar sits
  // in the layout under it, with nothing to measure (no jump on the first frame).
  const overlayFooter = scroll;

  const scrollChildren = <View style={inner}>{children}</View>;
  const body = scroll ? (
    keyboardAware ? (
      <KeyboardAwareScrollView
        style={styles.flex}
        contentContainerStyle={scrollContent}
        bottomOffset={KEYBOARD_GAP + (footer ? footerHeight - bottomInset : 0)}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        {scrollChildren}
      </KeyboardAwareScrollView>
    ) : (
      <ScrollView
        style={styles.flex}
        contentContainerStyle={scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        {scrollChildren}
      </ScrollView>
    )
  ) : keyboardAware ? (
    <KeyboardAvoidingView behavior="padding" style={[styles.flex, styles.centerColumn]}>
      <View style={[styles.flex, inner]}>{children}</View>
    </KeyboardAvoidingView>
  ) : (
    <View style={[styles.flex, styles.centerColumn]}>
      <View style={[styles.flex, inner]}>{children}</View>
    </View>
  );

  const onFooterLayout = (event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height;
    setFooterHeight((previous) => (previous === height ? previous : height));
  };

  const footerBar = footer ? (
    <Material
      style={[
        styles.footer,
        { paddingBottom: bottomInset },
        // A solid bar (web, Android) shows nothing of what scrolls beneath it: a hairline
        // marks its edge. Glass and blur need none.
        materialKind === 'solid' && {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: colors.separator,
        },
      ]}>
      <View style={styles.footerInner}>{footer}</View>
    </Material>
  ) : null;

  return (
    <SafeAreaView
      edges={safeEdges}
      style={[styles.flex, { backgroundColor: colors.background }]}
      testID={testID}>
      {body}
      {footerBar ? (
        keyboardAware ? (
          <KeyboardStickyView
            style={overlayFooter ? styles.footerPosition : undefined}
            // Open keyboard: drop the home-indicator padding, the bar sits right on the keys.
            offset={{ closed: 0, opened: bottomInset }}
            onLayout={overlayFooter ? onFooterLayout : undefined}>
            {footerBar}
          </KeyboardStickyView>
        ) : overlayFooter ? (
          <View style={styles.footerPosition} onLayout={onFooterLayout}>
            {footerBar}
          </View>
        ) : (
          footerBar
        )
      ) : null}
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
    paddingHorizontal: spacing.screen,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xxl,
    gap: spacing.lg,
  },
  footerPosition: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  footer: {
    alignItems: 'center',
  },
  footerInner: {
    width: '100%',
    maxWidth: MAX_CONTENT_WIDTH,
    paddingHorizontal: spacing.screen,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
});
