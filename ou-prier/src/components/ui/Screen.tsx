/**
 * Screen — the frame of every screen except the map tab.
 *
 * The rule (three situations, one mechanism per platform):
 *
 * iPhone, scrolling content (almost every screen): the scroll view IS the screen — it is the
 * root view (or the first child of a `collapsable={false}` wrapper when there is a footer) and
 * uses `contentInsetAdjustmentBehavior="automatic"`. UIKit then insets the content by exactly
 * what covers it, so the same code is right in all three situations:
 *   (a) in a tab, under a large-title header: below the large title and above the tab bar,
 *       content scrolling under both translucent bars, the title collapsing on scroll;
 *   (b) pushed, under a regular header (opaque, or Liquid Glass on iOS 26 where content
 *       scrolls beneath it);
 *   (c) without a header (welcome): below the status bar and above the home indicator.
 * No manual top padding, no SafeAreaView: `edges` only picks the left/right padding there.
 *
 * iPhone, non-scrolling content (the position picker's full-screen map): a SafeAreaView as
 * before; under the iOS 26 glass header — which covers the content — the header height is
 * added on top (read from the navigator, never hard-coded).
 *
 * Android and the web: a SafeAreaView with `edges`, as before. Headers are opaque there and
 * the tab bar takes its own room (Android's native tabs pad the bottom themselves), so tab
 * screens pass `TAB_SCREEN_EDGES`.
 *
 * Sticky footer: a material bar pinned to the bottom over the scrolling content. Its own
 * bottom padding is the bottom safe-area inset (home indicator; on iPhone inside a native tab,
 * the tab bar too, since each tab has its own safe-area provider) — never a fixed height. The
 * content gets matching room underneath so its end can scroll clear of the bar.
 */
import { use, useState, type ReactNode } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import {
  KeyboardAvoidingView,
  KeyboardAwareScrollView,
  KeyboardStickyView,
} from 'react-native-keyboard-controller';
import { SafeAreaView, useSafeAreaInsets, type Edge } from 'react-native-safe-area-context';

import { GLASS_CHROME } from '@/components/navigation/chrome';
import { MAX_CONTENT_WIDTH, spacing, useTheme } from '@/theme';

import { Material, useMaterialKind } from './Material';

export type ScreenProps = {
  children: ReactNode;
  /** Wrap the content in a vertical ScrollView (default) or lay it out in a plain View. */
  scroll?: boolean;
  /** Add the standard horizontal and vertical padding. Turn off for full-bleed content like the map. */
  padded?: boolean;
  /**
   * Safe-area edges to respect where a SafeAreaView frames the screen (Android, web, and
   * non-scrolling screens on iPhone). The default suits a screen under a navigation header:
   * sides and bottom. Screens in a tab leave out `bottom` (`TAB_SCREEN_EDGES`) — the tab bar
   * accounts for it — and screens without a header add `top`. On iPhone, scrolling screens
   * take their top and bottom insets from UIKit instead (see the comment at the top).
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
  /**
   * Scroll events of the content (scrolling screens only), about one per frame. Meant for
   * decisions that change rarely (has the title scrolled out of view?): derive a boolean and
   * set state only when it flips — never store the offset in React state.
   */
  onScroll?: ScrollViewProps['onScroll'];
};

const DEFAULT_EDGES: readonly Edge[] = ['left', 'right', 'bottom'];

/** Edges for a screen shown in a tab, whose bar takes care of the bottom inset itself. */
export const TAB_SCREEN_EDGES: readonly Edge[] = ['left', 'right'];

/** Space kept between the focused field and the top of the keyboard (or of the footer). */
const KEYBOARD_GAP = spacing.xl;

const IOS = Platform.OS === 'ios';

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
  onScroll,
}: ScreenProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const materialKind = useMaterialKind();
  // 0 when the screen has no header (welcome) or is not in a navigator.
  const headerHeight = use(HeaderHeightContext) ?? 0;
  const [footerHeight, setFooterHeight] = useState(0);
  const inner = [styles.inner, padded && styles.padded, contentStyle];
  const keyboardAware = keyboardAvoiding && NATIVE_KEYBOARD;

  /* ------------------------------ iPhone, scrolling content ------------------------------ */

  if (IOS && scroll) {
    // UIKit already insets the content by the bottom safe area (home indicator, tab bar);
    // the footer bar covers that much and more.
    const footerRoom = footer ? Math.max(0, footerHeight - insets.bottom) : 0;
    const contentContainerStyle = [
      styles.scrollContent,
      {
        paddingLeft: edges.includes('left') ? insets.left : 0,
        paddingRight: edges.includes('right') ? insets.right : 0,
        paddingBottom: footerRoom,
      },
    ];
    const scrollProps = {
      style: [styles.flex, { backgroundColor: colors.background }],
      contentContainerStyle,
      contentInsetAdjustmentBehavior: 'automatic' as const,
      keyboardShouldPersistTaps: 'handled' as const,
      showsVerticalScrollIndicator: false,
      onScroll,
      scrollEventThrottle: onScroll ? 16 : undefined,
      // Without a footer the scroll view is the root view: it carries the screen's test id.
      testID: footer ? undefined : testID,
    };
    const scrollView = keyboardAware ? (
      <KeyboardAwareScrollView {...scrollProps} bottomOffset={KEYBOARD_GAP + footerRoom}>
        <View style={inner}>{children}</View>
      </KeyboardAwareScrollView>
    ) : (
      <ScrollView {...scrollProps}>
        <View style={inner}>{children}</View>
      </ScrollView>
    );
    if (!footer) return scrollView;

    return (
      // `collapsable={false}` keeps this wrapper a real view, so the native header and tab bar
      // still find the scroll view as its first child (large-title collapse, scroll to top).
      <View
        collapsable={false}
        style={[styles.flex, { backgroundColor: colors.background }]}
        testID={testID}>
        {scrollView}
        <FooterBar
          keyboardAware={keyboardAware}
          bottomInset={insets.bottom}
          materialKind={materialKind}
          separatorColor={colors.separator}
          solidColor={colors.background}
          overlay
          onHeight={setFooterHeight}>
          {footer}
        </FooterBar>
      </View>
    );
  }

  /* --------------------- Android, web, and non-scrolling iPhone screens --------------------- */

  // With a footer, the bar itself covers the bottom safe area (its material runs to the edge
  // of the screen) and the content scrolls underneath it.
  const footerOwnsBottom = footer != null && edges.includes('bottom');
  // iOS 26 draws its glass header over the content: start below it.
  const underGlassHeader = IOS && GLASS_CHROME && headerHeight > 0;
  const safeEdges = edges.filter(
    (edge) => !(edge === 'bottom' && footerOwnsBottom) && !(edge === 'top' && underGlassHeader),
  );
  const bottomInset = footerOwnsBottom ? insets.bottom : 0;
  const scrollContent = [styles.scrollContent, footer ? { paddingBottom: footerHeight } : null];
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
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={onScroll ? 16 : undefined}>
        {scrollChildren}
      </KeyboardAwareScrollView>
    ) : (
      <ScrollView
        style={styles.flex}
        contentContainerStyle={scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={onScroll ? 16 : undefined}>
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

  return (
    <SafeAreaView
      edges={safeEdges}
      style={[
        styles.flex,
        { backgroundColor: colors.background },
        underGlassHeader && { paddingTop: headerHeight },
      ]}
      testID={testID}>
      {body}
      {footer ? (
        <FooterBar
          keyboardAware={keyboardAware}
          bottomInset={bottomInset}
          materialKind={materialKind}
          separatorColor={colors.separator}
          solidColor={colors.background}
          overlay={overlayFooter}
          onHeight={setFooterHeight}>
          {footer}
        </FooterBar>
      ) : null}
    </SafeAreaView>
  );
}

type FooterBarProps = {
  children: ReactNode;
  keyboardAware: boolean;
  /** Bottom padding inside the material, so it runs to the screen edge. */
  bottomInset: number;
  materialKind: ReturnType<typeof useMaterialKind>;
  separatorColor: string;
  /** The bar's colour where neither glass nor blur exists. */
  solidColor: string;
  /** Pinned over the content (scrolling screens) rather than laid out under it. */
  overlay: boolean;
  onHeight: (height: number) => void;
};

function FooterBar({
  children,
  keyboardAware,
  bottomInset,
  materialKind,
  separatorColor,
  solidColor,
  overlay,
  onHeight,
}: FooterBarProps) {
  const onLayout = overlay
    ? (event: LayoutChangeEvent) => onHeight(event.nativeEvent.layout.height)
    : undefined;

  const bar = (
    <Material
      // Without glass or blur (Android, web) a translucent bar would only show smudges of the
      // text scrolling under it: there it is the page's own colour, fully opaque.
      fallbackColor={solidColor}
      style={[
        styles.footer,
        { paddingBottom: bottomInset },
        // A solid bar (web, Android) shows nothing of what scrolls beneath it: a hairline
        // marks its edge. Glass and blur need none.
        materialKind === 'solid' && {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: separatorColor,
        },
      ]}>
      <View style={styles.footerInner}>{children}</View>
    </Material>
  );

  if (keyboardAware) {
    return (
      <KeyboardStickyView
        style={overlay ? styles.footerPosition : undefined}
        // Open keyboard: drop the bottom-inset padding, the bar sits right on the keys.
        offset={{ closed: 0, opened: bottomInset }}
        onLayout={onLayout}>
        {bar}
      </KeyboardStickyView>
    );
  }
  if (overlay) {
    return (
      <View style={styles.footerPosition} onLayout={onLayout}>
        {bar}
      </View>
    );
  }
  return bar;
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
