import type { ReactNode } from 'react';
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
   * Safe-area edges to respect. Screens under a navigation header should leave out `top`,
   * screens above the tab bar should leave out `bottom`.
   */
  edges?: readonly Edge[];
  /** Move the content up when the keyboard opens (forms). */
  keyboardAvoiding?: boolean;
  /** Pinned below the scrolling content, above the safe area (for a primary action). */
  footer?: ReactNode;
  testID?: string;
  contentStyle?: StyleProp<ViewStyle>;
};

const DEFAULT_EDGES: readonly Edge[] = ['left', 'right'];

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
      {keyboardAvoiding ? (
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={Platform.OS === 'ios' ? 88 : 0}>
          {content}
        </KeyboardAvoidingView>
      ) : (
        content
      )}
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
