import { IconButton } from '@/components/ui';

/**
 * Share, as a button of the navigation bar (trailing side): a bare symbol in the label colour,
 * like the bar's back chevron. On iOS 26 the system puts it on the bar's glass.
 */
export function HeaderShareButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <IconButton
      icon="share-variant"
      accessibilityLabel={label}
      onPress={onPress}
      color="text"
      size={22}
      testID="share"
    />
  );
}
