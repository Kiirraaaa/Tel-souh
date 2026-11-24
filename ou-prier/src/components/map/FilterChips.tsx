import { ScrollView, StyleSheet } from 'react-native';

import { Chip } from '@/components/ui';
import type { PlaceFilter, PlaceGroup } from '@/features/places/logic';
import { AMENITY_ICONS, amenityKey } from '@/features/places/presentation';
import type { Amenity } from '@/features/places/types';
import { useI18n, type TKey } from '@/i18n';
import { spacing } from '@/theme';

const GROUPS: { value: PlaceGroup; label: TKey }[] = [
  { value: 'all', label: 'map.groupAll' },
  { value: 'mosques', label: 'map.groupMosques' },
  { value: 'others', label: 'map.groupOthers' },
];
/** The amenities people filter on most; the full list is on each place. */
const FILTER_AMENITIES: Amenity[] = [
  'women_space',
  'wudu',
  'dedicated',
  'wheelchair',
  'no_purchase',
];

/** Toggles an amenity in a filter (pure). */
export function toggleAmenity(filter: PlaceFilter, amenity: Amenity): PlaceFilter {
  return {
    ...filter,
    amenities: filter.amenities.includes(amenity)
      ? filter.amenities.filter((item) => item !== amenity)
      : [...filter.amenities, amenity],
  };
}

/**
 * The filters under the search field: the kind of place (one of three), then the amenities
 * (any number), in one row that scrolls sideways. Always there — no separate filter screen.
 */
export function FilterChips({
  filter,
  onChange,
}: {
  filter: PlaceFilter;
  onChange: (next: PlaceFilter) => void;
}) {
  const { t } = useI18n();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      keyboardShouldPersistTaps="handled"
      accessibilityLabel={t('map.filtersLabel')}>
      {GROUPS.map((group) => (
        <Chip
          key={group.value}
          label={t(group.label)}
          selected={filter.group === group.value}
          onPress={() => onChange({ ...filter, group: group.value })}
          testID={`filter-${group.value}`}
        />
      ))}
      {FILTER_AMENITIES.map((amenity) => (
        <Chip
          key={amenity}
          label={t(amenityKey(amenity))}
          icon={AMENITY_ICONS[amenity]}
          selected={filter.amenities.includes(amenity)}
          onPress={() => onChange(toggleAmenity(filter, amenity))}
          testID={`filter-${amenity}`}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: {
    gap: spacing.sm,
    paddingHorizontal: spacing.screen,
    paddingVertical: spacing.xs,
  },
});
