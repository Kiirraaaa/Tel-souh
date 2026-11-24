import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { PlaceRow } from '@/components/PlaceRow';
import { Banner, EmptyState, InsetGroup, Screen, SkeletonRow } from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
import { withDistance } from '@/features/places/logic';
import { usePlaces } from '@/features/places/PlacesProvider';
import { isPlaceError, type Place } from '@/features/places/types';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { spacing, useMotion, useTheme } from '@/theme';

/** Where the text of a `PlaceRow` starts (its padding, badge and gap): separators begin there. */
const ROW_TEXT_INSET = spacing.md + 40 + spacing.md;

/** The places the user contributed, to review, edit or delete them. */
export default function MyPlacesScreen() {
  const { listMine } = usePlaces();
  const location = useLocation();
  const { settings } = useSettings();
  const { t } = useI18n();
  const motion = useMotion();
  const [mine, setMine] = useState<Place[] | null>(null);
  const [error, setError] = useState<TKey | null>(null);
  /** Asks for the list; `isCancelled` tells when the answer comes too late to be shown. */
  const load = useCallback(
    (isCancelled: () => boolean) =>
      listMine()
        .then((list) => {
          if (isCancelled()) return;
          setMine(list);
          setError(null);
        })
        .catch((cause: unknown) => {
          if (isCancelled()) return;
          setMine((current) => current ?? []);
          setError(`errors.${isPlaceError(cause) ? cause.code : 'unknown'}`);
        }),
    [listMine],
  );

  // Reload each time the screen comes back into view (after an edit or a deletion).
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void load(() => cancelled);
      return () => {
        cancelled = true;
      };
    }, [load]),
  );

  const empty = mine != null && mine.length === 0;

  return (
    <Screen testID="my-places-screen" contentStyle={empty ? styles.centred : undefined}>
      {error ? (
        <Banner
          tone="warning"
          message={t(error)}
          actionLabel={t('common.retry')}
          onAction={() => void load(() => false)}
        />
      ) : null}
      {mine == null ? (
        <InsetGroup>
          <View accessible accessibilityRole="progressbar" accessibilityLabel={t('common.loading')}>
            <SkeletonRow />
            <Separator />
            <SkeletonRow />
          </View>
        </InsetGroup>
      ) : mine.length === 0 ? (
        <EmptyState
          icon="map-marker-plus-outline"
          title={t('myPlaces.empty')}
          message={t('myPlaces.emptyHint')}
          actionLabel={t('map.add')}
          onAction={() => router.push('/add')}
        />
      ) : (
        <InsetGroup>
          {/* Newest first, as returned; distances are shown but do not reorder the list. */}
          {mine.map((place, index) => (
            <Animated.View key={place.id} entering={motion.listEntering(index)}>
              {index > 0 ? <Separator /> : null}
              <PlaceRow
                entry={withDistance([place], location.effective, settings.walkingSpeedKmh)[0]}
                // The group rounds the outer corners and clips the press highlight.
                position="middle"
                onPress={() => router.push({ pathname: '/place/[id]', params: { id: place.id } })}
                testID={`my-place-${place.id}`}
              />
            </Animated.View>
          ))}
        </InsetGroup>
      )}
    </Screen>
  );
}

function Separator() {
  const { colors } = useTheme();
  return <View style={[styles.separator, { backgroundColor: colors.separator }]} />;
}

const styles = StyleSheet.create({
  centred: {
    flex: 1,
    justifyContent: 'center',
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: ROW_TEXT_INSET,
  },
});
