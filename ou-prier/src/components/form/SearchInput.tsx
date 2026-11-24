import type { Ref } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
  type TextInputProps,
} from 'react-native';

import { Icon } from '@/components/ui';
import { HIT_TARGET, radius, rounded, spacing, typography, useTheme } from '@/theme';

export type SearchInputProps = Omit<TextInputProps, 'style' | 'placeholderTextColor' | 'value'> & {
  value: string;
  onChangeText: (text: string) => void;
  /** Read by screen readers for the clear button. */
  clearLabel: string;
  inputRef?: Ref<TextInputInstance>;
};

/**
 * The iOS search field: a grey rounded field with a magnifier, and a clear button (a filled
 * cross) while there is text. Same shape as the search field of the map's sheet.
 */
export function SearchInput({
  value,
  onChangeText,
  clearLabel,
  inputRef,
  testID,
  ...rest
}: SearchInputProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.field, { backgroundColor: colors.fill }]}>
      <Icon name="magnify" size={19} color="textSecondary" weight="medium" />
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        placeholderTextColor={colors.textMuted}
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        clearButtonMode="never"
        enterKeyHint="search"
        maxFontSizeMultiplier={1.4}
        testID={testID}
        {...rest}
        style={[styles.input, { color: colors.text }]}
      />
      {value.length > 0 ? (
        <Pressable
          onPress={() => onChangeText('')}
          accessibilityRole="button"
          accessibilityLabel={clearLabel}
          hitSlop={10}
          testID={testID ? `${testID}-clear` : undefined}
          style={({ pressed }) => [styles.clear, pressed && styles.pressed]}>
          <Icon name="close-circle" size={18} color="textMuted" />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    flex: 1,
    minWidth: 0,
    minHeight: HIT_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.sm,
    ...rounded(radius.md),
  },
  input: {
    ...typography.body,
    flex: 1,
    // A browser input has a natural width: without this it pushes the clear button out.
    minWidth: 0,
    alignSelf: 'stretch',
    paddingVertical: 0,
    // iOS shows focus with the caret only.
    ...(Platform.OS === 'web' ? { outlineWidth: 0, outlineStyle: 'solid' as const } : null),
  },
  clear: {
    padding: spacing.xxs,
  },
  pressed: {
    opacity: 0.5,
  },
});
