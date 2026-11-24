import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { Icon, ListRow, PressableScale, RowDivider, Text, type IconName } from '@/components/ui';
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
            <Text variant="body" color="textSecondary" numberOfLines={1} style={styles.value}>
              {current?.label}
            </Text>
            <Icon
              name={open ? 'chevron-up' : 'chevron-down'}
              size={Platform.OS === 'ios' ? 14 : 20}
              color="textMuted"
              weight="semibold"
            />
          </View>
        }
        onPress={() => setOpen((isOpen) => !isOpen)}
        testID={testID}
      />
      {open ? (
        <View style={styles.choices} accessibilityRole="radiogroup">
          <RowDivider />
          {hint ? (
            <Text variant="footnote" color="textSecondary" style={styles.hint}>
              {hint}
            </Text>
          ) : null}
          {choices.map((choice, index) => {
            const selected = choice.value === value;
            return (
              <View key={choice.value}>
                {index > 0 ? <RowDivider /> : null}
                <PressableScale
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
                  scale={false}
                  dim={false}
                  style={styles.choice}
                  pressedStyle={{ backgroundColor: colors.fillStrong }}>
                  <View style={styles.choiceTexts}>
                    <Text variant="body">{choice.label}</Text>
                    {choice.detail ? (
                      <Text variant="footnote" color="textSecondary">
                        {choice.detail}
                      </Text>
                    ) : null}
                  </View>
                  {/* The current choice carries a checkmark, as in iOS selection lists. */}
                  <View style={styles.check}>
                    {selected ? (
                      <Icon name="check" size={20} color="primary" weight="semibold" />
                    ) : null}
                  </View>
                </PressableScale>
              </View>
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
    paddingBottom: spacing.xs,
    gap: 0,
  },
  hint: {
    paddingTop: spacing.sm,
    // Lined up with the row titles, after the icon tile.
    paddingLeft: spacing.lg + 30 + spacing.md,
    paddingRight: spacing.lg,
    paddingBottom: spacing.sm,
  },
  choice: {
    minHeight: HIT_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: spacing.lg + 30 + spacing.md,
    paddingRight: spacing.lg,
    paddingVertical: spacing.sm + 2,
  },
  choiceTexts: {
    flex: 1,
  },
  check: {
    width: 22,
    alignItems: 'center',
  },
});
