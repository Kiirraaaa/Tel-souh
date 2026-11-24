import type { ReactNode, Ref } from 'react';
import {
  Platform,
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
  type TextInputProps,
} from 'react-native';

import { Icon, SectionHeader, Text } from '@/components/ui';
import { HIT_TARGET, radius, rounded, spacing, typography, useTheme } from '@/theme';

export type FormFieldProps = Omit<TextInputProps, 'style' | 'placeholderTextColor'> & {
  /** Shown above the group, in footnote style (the iOS section header). */
  label: string;
  /** Added after the label ("facultatif"); pass the translated word. */
  optionalLabel?: string;
  /** Shown under the field in the danger colour; also marks the field as invalid. */
  error?: string | null;
  /** Shown under the field when there is no error (what the field is for, a consequence). */
  hint?: ReactNode;
  inputRef?: Ref<TextInputInstance>;
};

/**
 * A text field the iOS way: on its own rounded group, no outline at rest, its label above as a
 * section header. When the value is refused, the field takes a red outline and says what is
 * wrong right under it — never in an alert.
 */
export function FormField({
  label,
  optionalLabel,
  error,
  hint,
  inputRef,
  multiline,
  testID,
  ...rest
}: FormFieldProps) {
  const { colors } = useTheme();
  const invalid = Boolean(error);

  return (
    <View>
      <SectionHeader title={optionalLabel ? `${label} · ${optionalLabel}` : label} />
      <TextInput
        ref={inputRef}
        accessibilityLabel={label}
        aria-invalid={invalid}
        multiline={multiline}
        placeholderTextColor={colors.textMuted}
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        testID={testID}
        {...rest}
        style={[
          styles.input,
          multiline && styles.multiline,
          {
            color: colors.text,
            backgroundColor: colors.surface,
            borderColor: invalid ? colors.danger : 'transparent',
          },
        ]}
      />
      {invalid ? (
        <View style={styles.message} testID={testID ? `${testID}-error` : undefined}>
          <Icon name="alert-circle-outline" size={15} color="danger" />
          <Text
            variant="footnote"
            color="danger"
            accessibilityLiveRegion="polite"
            style={styles.messageText}>
            {error}
          </Text>
        </View>
      ) : hint ? (
        <Text variant="footnote" color="textSecondary" style={styles.hint}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  input: {
    ...typography.body,
    minHeight: HIT_TARGET + 4,
    borderWidth: 1.5,
    ...rounded(radius.lg),
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    // The browser's own focus ring is not how iOS shows focus (the caret does).
    ...(Platform.OS === 'web' ? { outlineWidth: 0, outlineStyle: 'solid' as const } : null),
  },
  multiline: {
    minHeight: 104,
    textAlignVertical: 'top',
    paddingTop: spacing.md,
  },
  message: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingTop: 6,
  },
  messageText: {
    flex: 1,
  },
  hint: {
    paddingHorizontal: spacing.lg,
    paddingTop: 6,
  },
});
