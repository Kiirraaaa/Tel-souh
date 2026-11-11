import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { PlaceRow } from '@/components/PlaceRow';
import { Banner, EmptyState, LoadingIndicator, Screen } from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
import { withDistance } from '@/features/places/logic';
import { usePlaces } from '@/features/places/PlacesProvider';
import { isPlaceError, type Place } from '@/features/places/types';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { spacing } from '@/theme';

/** The places the user contributed, to review, edit or delete them. */
export default function MyPlacesScreen() {
  const { listMine } = usePlaces();
  const location = useLocation();
  const { settings } = useSettings();
  const { t } = useI18n();
  const [mine, setMine] = useState<Place[] | null>(null);
  const [error, setError] = useState<TKey | null>(null);

  // Reload each time the screen comes back into view (after an edit or a deletion).
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      listMine()
        .then((list) => {
          if (cancelled) return;
          setMine(list);
          setError(null);
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          setMine((current) => current ?? []);
          setError(`errors.${isPlaceError(cause) ? cause.code : 'unknown'}`);
        });
      return () => {
        cancelled = true;
      };
    }, [listMine]),
  );

  return (
    <Screen testID="my-places-screen">
      {error ? <Banner tone="warning" message={t(error)} /> : null}
      {mine == null ? (
        <LoadingIndicator label={t('common.loading')} />
      ) : mine.length === 0 ? (
        <EmptyState
          icon="map-marker-plus-outline"
          title={t('myPlaces.empty')}
          message={t('myPlaces.emptyHint')}
          actionLabel={t('map.add')}
          onAction={() => router.push('/add')}
        />
      ) : (
        <View style={styles.list}>
          {/* Newest first, as returned; distances are shown but do not reorder the list. */}
          {mine.map((place) => (
            <PlaceRow
              key={place.id}
              entry={withDistance([place], location.effective, settings.walkingSpeedKmh)[0]}
              onPress={() => router.push({ pathname: '/place/[id]', params: { id: place.id } })}
              testID={`my-place-${place.id}`}
            />
          ))}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: spacing.sm,
  },
});
