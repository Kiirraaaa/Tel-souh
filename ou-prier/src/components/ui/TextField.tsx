import { useState } from 'react';
import { Platform, StyleSheet, TextInput, View, type TextInputProps } from 'react-native';

import { HIT_TARGET, radius, rounded, spacing, typography, useTheme } from '@/theme';

import { Icon } from './Icon';
import { Text } from './Text';

export type TextFieldProps = Omit<TextInputProps, 'style' | 'placeholderTextColor'> & {
  label: string;
  /** Shown under the field in a quiet colour. */
  hint?: string;
  /** Shown under the field in the danger colour; also marks the field as invalid. */
  error?: string | null;
  /** Adds "(optional)"-style text after the label; pass the already translated word. */
  optionalLabel?: string;
};

/**
 * A filled iOS-style text field with its label above. An error outlines the field in red and
 * says what is wrong right under it (never in an alert).
 */
export function TextField({
  label,
  hint,
  error,
  optionalLabel,
  multiline,
  ...rest
}: TextFieldProps) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  const hasError = Boolean(error);

  return (
    <View style={styles.wrapper}>
      <View style={styles.labelRow}>
        <Text variant="subheadStrong">{label}</Text>
        {optionalLabel ? (
          <Text variant="footnote" color="textMuted">
            {optionalLabel}
          </Text>
        ) : null}
      </View>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={hint}
        multiline={multiline}
        placeholderTextColor={colors.textMuted}
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        onFocus={(event) => {
          setFocused(true);
          rest.onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          rest.onBlur?.(event);
        }}
        {...rest}
        style={[
          styles.input,
          multiline && styles.multiline,
          {
            color: colors.text,
            backgroundColor: hasError ? colors.dangerSoft : colors.fill,
            borderColor: hasError ? colors.danger : focused ? colors.primary : 'transparent',
          },
        ]}
      />
      {hasError ? (
        <View style={styles.message}>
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
        <Text variant="footnote" color="textMuted">
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    gap: spacing.xs + 2,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
  },
  input: {
    ...typography.body,
    minHeight: HIT_TARGET + 4,
    borderWidth: 1.5,
    ...rounded(radius.sm + 2),
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    // The browser's own focus ring would double the field's focus border.
    ...(Platform.OS === 'web' ? { outlineWidth: 0 } : null),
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
  },
  messageText: {
    flex: 1,
  },
});
