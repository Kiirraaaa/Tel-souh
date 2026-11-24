import { StyleSheet } from 'react-native';

import { Icon, PressableScale, Text } from '@/components/ui';
import { radius, spacing, useTheme } from '@/theme';

import { SEARCH_FIELD_HEIGHT } from './sheet-logic';

/**
 * A button that looks like an iOS search field (magnifier, grey fill, placeholder text): the
 * search itself happens on its own screen, so nothing here takes the keyboard.
 */
export function SearchField({
  label,
  onPress,
  testID,
}: {
  label: string;
  onPress: () => void;
  testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      scale={false}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      style={[styles.field, { backgroundColor: colors.fill }]}
      pressedStyle={{ backgroundColor: colors.fillStrong }}>
      <Icon name="magnify" size={19} color="textSecondary" weight="medium" />
      <Text
        variant="body"
        color="textSecondary"
        numberOfLines={1}
        maxFontSizeMultiplier={1.3}
        style={styles.label}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  field: {
    height: SEARCH_FIELD_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderCurve: 'continuous',
  },
  label: {
    flex: 1,
  },
});
