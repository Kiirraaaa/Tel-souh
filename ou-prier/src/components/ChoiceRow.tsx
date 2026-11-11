import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Icon, ListRow, Text, type IconName } from '@/components/ui';
import { HIT_TARGET, spacing, useTheme } from '@/theme';

export type Choice<T extends string> = { value: T; label: string; detail?: string };

export type ChoiceRowProps<T extends string> = {
  title: string;
  icon?: IconName;
  /** Explains the setting; shown when the list of choices is open. */
  hint?: string;
  choices: readonly Choice<T>[];
  value: T;
  onChange: (value: T) => void;
  testID?: string;
};

/**
 * A setting with a list of choices that opens in place: tapping the row shows the options
 * below it, tapping an option selects it and closes the list. Works the same on every
 * platform and needs no separate screen.
 */
export function ChoiceRow<T extends string>({
  title,
  icon,
  hint,
  choices,
  value,
  onChange,
  testID,
}: ChoiceRowProps<T>) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const current = choices.find((choice) => choice.value === value);

  return (
    <View>
      <ListRow
        title={title}
        icon={icon}
        value={current?.label}
        chevron={false}
        right={
          <View style={styles.right}>
            <Text variant="small" color="textSecondary" numberOfLines={1} style={styles.value}>
              {current?.label}
            </Text>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} size={22} color="textMuted" />
          </View>
        }
        onPress={() => setOpen((isOpen) => !isOpen)}
        testID={testID}
      />
      {open ? (
        <View
          style={[styles.choices, { backgroundColor: colors.surfaceAlt }]}
          accessibilityRole="radiogroup">
          {hint ? (
            <Text variant="caption" color="textSecondary" style={styles.hint}>
              {hint}
            </Text>
          ) : null}
          {choices.map((choice) => {
            const selected = choice.value === value;
            return (
              <Pressable
                key={choice.value}
                onPress={() => {
                  onChange(choice.value);
                  setOpen(false);
                }}
                accessibilityRole="radio"
                accessibilityLabel={
                  choice.detail ? `${choice.label}, ${choice.detail}` : choice.label
                }
                accessibilityState={{ selected, checked: selected }}
                testID={testID ? `${testID}-${choice.value}` : undefined}
                style={({ pressed }) => [styles.choice, pressed && styles.pressed]}>
                <Icon
                  name={selected ? 'radiobox-marked' : 'radiobox-blank'}
                  size={22}
                  color={selected ? 'primary' : 'textMuted'}
                />
                <View style={styles.choiceTexts}>
                  <Text variant={selected ? 'bodyStrong' : 'body'}>{choice.label}</Text>
                  {choice.detail ? (
                    <Text variant="caption" color="textSecondary">
                      {choice.detail}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    maxWidth: '55%',
  },
  value: {
    flexShrink: 1,
    textAlign: 'right',
  },
  choices: {
    paddingVertical: spacing.sm,
  },
  hint: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  choice: {
    minHeight: HIT_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  choiceTexts: {
    flex: 1,
  },
  pressed: {
    opacity: 0.6,
  },
});
