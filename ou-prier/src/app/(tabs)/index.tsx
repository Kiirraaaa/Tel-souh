import { Redirect, router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PlaceRow } from '@/components/PlaceRow';
import { PrayerBanner } from '@/components/PrayerBanner';
import {
  Banner,
  Button,
  Chip,
  EmptyState,
  Icon,
  IconButton,
  LoadingIndicator,
  Text,
} from '@/components/ui';
import { defaultCenterForRegion } from '@/features/location/default-center';
import { useLocation } from '@/features/location/LocationProvider';
import {
  PlacesMap,
  getDefaultTiles,
  placesToMarkers,
  type MapColors,
  type MapRegion,
  type PlacesMapHandle,
} from '@/features/map';
import {
  NO_FILTER,
  filterPlaces,
  isFilterActive,
  withDistance,
  type PlaceFilter,
  type PlaceGroup,
  type PlaceWithDistance,
  visitFollowUp,
} from '@/features/places/logic';
import { usePlaces } from '@/features/places/PlacesProvider';
import { AMENITY_ICONS, amenityKey, placeTitle } from '@/features/places/presentation';
import { isPlaceError, type Amenity } from '@/features/places/types';
import { usePrayerStatus } from '@/features/prayer/usePrayerStatus';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { boundsContain, scaleBounds, type LatLng } from '@/lib/geo';
import { HIT_TARGET, elevation, radius, spacing, useTheme } from '@/theme';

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

const MAX_ROWS = 60;
const TILES = getDefaultTiles();
/** Wait for the map to settle before asking the free data services for a new area. */
const LOAD_DEBOUNCE_MS = 700;
const VISIT_PROMPT_AFTER_MS = 10 * 60_000;
const VISIT_PROMPT_UNTIL_MS = 3 * 86_400_000;

export default function MapScreen() {
  const { settings, resolved, ready, update } = useSettings();
  const location = useLocation();
  const places = usePlaces();
  const live = usePrayerStatus();
  const { colors, scheme } = useTheme();
  const { t, lang } = useI18n();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const wide = window.width >= 900;

  const map = useRef<PlacesMapHandle>(null);
  const [region, setRegion] = useState<MapRegion | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<PlaceFilter>(NO_FILTER);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [listOpen, setListOpen] = useState(true);
  const [tilesFailed, setTilesFailed] = useState(false);
  /** What to say after the answer to "were you able to pray there?", for a few seconds. */
  const [visitNotice, setVisitNotice] = useState<'thanks' | 'noted' | 'failed' | null>(null);
  const [answering, setAnswering] = useState(false);

  // Where the map opens. Decided once the saved settings are known, then never changed:
  // later moves go through the map handle so the map keeps its state.
  const [initial, setInitial] = useState<{ center: LatLng; zoom: number } | null>(null);
  if (ready && !initial) {
    const known = location.effective;
    const last = settings.lastView;
    const fallback = defaultCenterForRegion(resolved.regionCode);
    setInitial(
      known
        ? { center: known, zoom: 15 }
        : last
          ? // Reopen where the user last was: instant, and already in the device cache.
            { center: { lat: last.lat, lng: last.lng }, zoom: last.zoom }
          : { center: { lat: fallback.lat, lng: fallback.lng }, zoom: 12 },
    );
  }

  // Follow the first position fix, and any city chosen by hand; not every later GPS update.
  const centredOn = useRef<string | null>(null);
  const effective = location.effective;
  const source = location.source;
  // Choosing the same city again is a request to go back to it.
  const cityChosenAt = settings.manualLocation?.chosenAt ?? 0;
  useEffect(() => {
    if (!effective || !initial) return;
    const key =
      source === 'manual' ? `manual:${effective.lat},${effective.lng},${cityChosenAt}` : 'device';
    if (centredOn.current === key) return;
    centredOn.current = key;
    map.current?.flyTo(effective, source === 'manual' ? 14 : 15);
  }, [effective, source, initial, cityChosenAt]);

  const { loadRegion } = places;
  const loadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstLoad = useRef(true);
  const onRegionChange = useCallback(
    (next: MapRegion) => {
      setRegion(next);
      if (loadTimer.current) clearTimeout(loadTimer.current);
      const delay = firstLoad.current ? 0 : LOAD_DEBOUNCE_MS;
      firstLoad.current = false;
      loadTimer.current = setTimeout(() => {
        loadRegion(next.bounds);
        update({ lastView: { lat: next.center.lat, lng: next.center.lng, zoom: next.zoom } });
      }, delay);
    },
    [loadRegion, update],
  );
  useEffect(
    () => () => {
      if (loadTimer.current) clearTimeout(loadTimer.current);
    },
    [],
  );

  const mapColors = useMemo<MapColors>(
    () => ({
      mosque: colors.markerMosque,
      prayerRoom: colors.markerPrayerRoom,
      community: colors.markerCommunity,
      mine: colors.markerMine,
      user: colors.markerUser,
      selection: colors.text,
      background: colors.surfaceAlt,
    }),
    [colors],
  );

  const shown = useMemo(
    () => filterPlaces(places.places, filter, settings.hiddenPlaceIds),
    [places.places, filter, settings.hiddenPlaceIds],
  );
  const markers = useMemo(() => placesToMarkers(shown), [shown]);

  const fromDevice = source === 'device';
  const entries = useMemo<PlaceWithDistance[]>(() => {
    const inView = region
      ? shown.filter((place) => boundsContain(scaleBounds(region.bounds, 1.15), place))
      : shown;
    if (effective)
      return withDistance(inView, effective, settings.walkingSpeedKmh).slice(0, MAX_ROWS);
    // Without a position, list what is nearest the middle of the map, without distances.
    return withDistance(inView, region?.center ?? null, settings.walkingSpeedKmh)
      .slice(0, MAX_ROWS)
      .map((entry) => ({ place: entry.place, meters: null, walkMinutes: null }));
  }, [shown, region, effective, settings.walkingSpeedKmh]);

  const running =
    fromDevice && live.status?.current && live.minutesRemaining != null
      ? { prayer: live.status.current.name, minutesLeft: live.minutesRemaining }
      : null;

  const openPlace = useCallback((id: string) => {
    router.push({ pathname: '/place/[id]', params: { id } });
  }, []);

  const selectedEntry = useMemo(() => {
    if (!selectedId) return null;
    const place = shown.find((candidate) => candidate.id === selectedId);
    if (!place) return null;
    return withDistance([place], effective, settings.walkingSpeedKmh)[0];
  }, [selectedId, shown, effective, settings.walkingSpeedKmh]);

  const onLocate = useCallback(async () => {
    if (location.position) {
      map.current?.flyTo(location.position, 16);
      return;
    }
    // No position from the phone: go back to the city chosen by hand, if there is one.
    if (location.effective) {
      map.current?.flyTo(location.effective, 14);
      return;
    }
    if (location.status !== 'granted') await location.request();
  }, [location]);

  const addAt = useCallback(
    (position: LatLng | null) => {
      const target = position ?? region?.center ?? effective;
      router.push({
        pathname: '/add',
        params: target ? { lat: String(target.lat), lng: String(target.lng) } : {},
      });
    },
    [region, effective],
  );

  const toggleAmenity = (amenity: Amenity) =>
    setFilter((current) => ({
      ...current,
      amenities: current.amenities.includes(amenity)
        ? current.amenities.filter((item) => item !== amenity)
        : [...current.amenities, amenity],
    }));

  /* ---- "Were you able to pray there?" after the user asked for directions ---- */
  const visit = settings.pendingVisit;
  const visitAge = visit ? live.now.getTime() - Date.parse(visit.at) : 0;
  const askVisit =
    visit != null && visitAge > VISIT_PROMPT_AFTER_MS && visitAge < VISIT_PROMPT_UNTIL_MS;
  const { setConfirmed } = places;
  const answerVisit = useCallback(
    async (prayed: boolean) => {
      if (!visit || answering) return;
      const followUp = visitFollowUp(visit.placeId, prayed);
      if (followUp !== 'confirm') {
        update({ pendingVisit: null });
        if (followUp === 'report') {
          router.push({ pathname: '/report/[id]', params: { id: visit.placeId } });
        } else if (prayed) {
          setVisitNotice('noted');
        }
        return;
      }
      setAnswering(true);
      try {
        const place = await setConfirmed(visit.placeId, true);
        update({ pendingVisit: null });
        // Only a confirmation on a shared place helps anyone else.
        setVisitNotice(place.source === 'community' ? 'thanks' : 'noted');
      } catch (cause) {
        // Refused for good (their own place, one removed since): stop asking. Otherwise the
        // answer did not get through: say so and keep the question.
        const code = isPlaceError(cause) ? cause.code : 'unknown';
        if (code === 'forbidden' || code === 'not_found') update({ pendingVisit: null });
        else setVisitNotice('failed');
      } finally {
        setAnswering(false);
      }
    },
    [visit, answering, update, setConfirmed],
  );
  useEffect(() => {
    if (!visitNotice) return;
    const timer = setTimeout(() => setVisitNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [visitNotice]);

  if (ready && !settings.onboardingDone) return <Redirect href="/welcome" />;
  if (!ready || !initial)
    return <View style={[styles.flex, { backgroundColor: colors.background }]} />;

  const needsLocationPrompt =
    !effective &&
    (location.status === 'prompt' ||
      location.status === 'denied' ||
      location.status === 'unavailable');
  const statusMessage = tilesFailed
    ? t('map.tilesError')
    : places.region.tooLarge
      ? t('map.zoomIn')
      : places.region.loading
        ? t('map.loading')
        : null;

  const listHeader = (
    <View style={styles.listHeader}>
      {askVisit && visit ? (
        <View style={[styles.visit, { backgroundColor: colors.primarySoft }]}>
          <Text variant="smallStrong" color="onPrimarySoft">
            {t('map.visitQuestion', { name: visit.placeName })}
          </Text>
          <View style={styles.visitActions}>
            <Button
              title={t('common.yes')}
              loading={answering}
              onPress={() => void answerVisit(true)}
              testID="visit-yes"
            />
            <Button
              title={t('common.no')}
              variant="secondary"
              onPress={() => void answerVisit(false)}
              testID="visit-no"
            />
          </View>
        </View>
      ) : null}
      {visitNotice ? (
        <Banner
          tone={visitNotice === 'failed' ? 'warning' : 'success'}
          message={t(
            visitNotice === 'thanks'
              ? 'map.visitThanks'
              : visitNotice === 'noted'
                ? 'map.visitNoted'
                : 'map.visitFailed',
          )}
          testID="visit-notice"
        />
      ) : null}

      {needsLocationPrompt ? (
        <View
          style={[styles.prompt, { backgroundColor: colors.surface, borderColor: colors.border }]}
          testID="location-prompt">
          <Text variant="subheading">{t('map.locationTitle')}</Text>
          <Text variant="small" color="textSecondary">
            {location.status === 'denied' && !location.canAskAgain
              ? t('map.locationDenied')
              : t('map.locationBody')}
          </Text>
          <View style={styles.visitActions}>
            {location.status !== 'unavailable' && location.canAskAgain ? (
              <Button
                title={t('map.locationAllow')}
                icon="crosshairs-gps"
                onPress={() => void location.request()}
                testID="allow-location"
              />
            ) : null}
            <Button
              title={t('map.locationChooseCity')}
              variant="secondary"
              icon="magnify"
              onPress={() => router.push('/search')}
              testID="choose-city"
            />
          </View>
        </View>
      ) : null}

      {places.region.osmStatus === 'error' || places.region.osmStatus === 'partial' ? (
        <Banner
          tone="warning"
          message={t(places.region.osmStatus === 'error' ? 'map.osmError' : 'map.osmPartial')}
          actionLabel={t('common.retry')}
          onAction={places.reload}
          testID="osm-warning"
        />
      ) : places.region.osmStatus === 'stale' ? (
        <Text variant="caption" color="textMuted">
          {t('map.osmStale')}
        </Text>
      ) : null}
      {places.region.contributedError ? (
        <Banner
          tone="warning"
          message={t('map.communityError')}
          actionLabel={t('common.retry')}
          onAction={places.reload}
        />
      ) : null}

      {selectedEntry ? (
        <PlaceRow
          entry={selectedEntry}
          running={running}
          selected
          onPress={() => openPlace(selectedEntry.place.id)}
          testID="selected-place"
        />
      ) : null}
    </View>
  );

  const listEmpty = places.region.loading ? (
    <LoadingIndicator label={t('map.loading')} />
  ) : places.region.tooLarge ? (
    <EmptyState icon="magnify" title={t('map.zoomIn')} />
  ) : isFilterActive(filter) ? (
    <EmptyState
      icon="filter-variant"
      title={t('map.emptyFiltered')}
      actionLabel={t('map.clearFilters')}
      onAction={() => setFilter(NO_FILTER)}
    />
  ) : (
    <EmptyState
      icon="map-marker-plus-outline"
      title={t('map.empty')}
      message={t('map.emptyHint')}
      actionLabel={t('map.add')}
      onAction={() => addAt(null)}
    />
  );

  const panelHeight = wide
    ? undefined
    : listOpen
      ? Math.max(260, Math.round(window.height * 0.42))
      : 56;

  return (
    <View
      style={[styles.flex, wide && styles.wide, { backgroundColor: colors.background }]}
      testID="map-screen">
      <View style={styles.flex}>
        <PlacesMap
          ref={map}
          markers={markers}
          selectedId={selectedId}
          userLocation={location.position}
          initialCenter={initial.center}
          initialZoom={initial.zoom}
          colorScheme={scheme}
          colors={mapColors}
          tiles={TILES}
          lang={lang}
          onRegionChange={onRegionChange}
          onMarkerPress={(id) => {
            setSelectedId(id);
            setListOpen(true);
          }}
          onMapPress={() => setSelectedId(null)}
          onLongPress={addAt}
          onTileError={() => setTilesFailed(true)}
          style={StyleSheet.absoluteFill}
        />

        <View style={[styles.top, { paddingTop: insets.top + spacing.sm }]}>
          <PrayerBanner live={live} onPress={() => router.navigate('/prayers')} />

          <View style={styles.searchRow}>
            <Pressable
              onPress={() => router.push('/search')}
              accessibilityRole="button"
              accessibilityLabel={t('map.search')}
              testID="open-search"
              style={({ pressed }) => [
                styles.search,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  opacity: pressed ? 0.85 : 1,
                },
                elevation(2, colors.shadow),
              ]}>
              <Icon name="magnify" size={20} color="textSecondary" />
              <Text variant="small" color="textSecondary" numberOfLines={1} style={styles.flex}>
                {settings.manualLocation
                  ? t('map.manualLocation', { label: settings.manualLocation.label })
                  : t('map.search')}
              </Text>
            </Pressable>
            <IconButton
              icon="tune-variant"
              variant="floating"
              color={isFilterActive(filter) ? 'accent' : 'primary'}
              accessibilityLabel={t('map.filters')}
              onPress={() => setFiltersOpen((open) => !open)}
              testID="toggle-filters"
            />
          </View>

          {filtersOpen ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filters}
              keyboardShouldPersistTaps="handled">
              {GROUPS.map((group) => (
                <Chip
                  key={group.value}
                  label={t(group.label)}
                  selected={filter.group === group.value}
                  onPress={() => setFilter((current) => ({ ...current, group: group.value }))}
                  testID={`filter-${group.value}`}
                />
              ))}
              {FILTER_AMENITIES.map((amenity) => (
                <Chip
                  key={amenity}
                  label={t(amenityKey(amenity))}
                  icon={AMENITY_ICONS[amenity]}
                  selected={filter.amenities.includes(amenity)}
                  onPress={() => toggleAmenity(amenity)}
                  testID={`filter-${amenity}`}
                />
              ))}
            </ScrollView>
          ) : null}

          {statusMessage ? (
            <View
              style={[
                styles.status,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
              accessibilityLiveRegion="polite"
              testID="map-status">
              <Text variant="caption" color="textSecondary">
                {statusMessage}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.fabs}>
          <IconButton
            icon="crosshairs-gps"
            variant="floating"
            accessibilityLabel={t('map.locate')}
            onPress={() => void onLocate()}
            testID="locate"
          />
          <Pressable
            onPress={() => addAt(null)}
            accessibilityRole="button"
            accessibilityLabel={t('map.add')}
            testID="add-place"
            style={({ pressed }) => [
              styles.addButton,
              { backgroundColor: pressed ? colors.primaryPressed : colors.primary },
              elevation(3, colors.shadow),
            ]}>
            <Icon name="plus" size={22} color="onPrimary" />
            <Text variant="smallStrong" color="onPrimary">
              {t('map.add')}
            </Text>
          </Pressable>
        </View>
      </View>

      <View
        style={[
          styles.panel,
          wide ? styles.panelWide : { height: panelHeight },
          { backgroundColor: colors.background, borderColor: colors.border },
        ]}>
        <Pressable
          onPress={() => setListOpen((open) => !open)}
          disabled={wide}
          accessibilityRole="button"
          accessibilityLabel={listOpen ? t('map.hideList') : t('map.showList')}
          accessibilityState={{ expanded: listOpen }}
          testID="toggle-list"
          style={styles.panelHeader}>
          <Text variant="subheading" testID="place-count">
            {t('map.nearby', { count: entries.length })}
          </Text>
          {wide ? null : (
            <Icon
              name={listOpen ? 'chevron-down' : 'format-list-bulleted'}
              size={22}
              color="textSecondary"
            />
          )}
        </Pressable>

        {listOpen || wide ? (
          <FlatList
            data={
              selectedEntry
                ? entries.filter((entry) => entry.place.id !== selectedEntry.place.id)
                : entries
            }
            keyExtractor={(entry) => entry.place.id}
            renderItem={({ item }) => (
              <PlaceRow
                entry={item}
                running={running}
                onPress={() => openPlace(item.place.id)}
                testID={`place-row-${item.place.id}`}
              />
            )}
            ListHeaderComponent={listHeader}
            ListEmptyComponent={selectedEntry ? undefined : listEmpty}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
            accessibilityLabel={placeListLabel(entries, t)}
          />
        ) : null}
      </View>
    </View>
  );
}

function placeListLabel(entries: PlaceWithDistance[], t: (key: TKey) => string): string {
  return entries
    .slice(0, 3)
    .map((entry) => placeTitle(entry.place, t))
    .join(', ');
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  wide: {
    flexDirection: 'row-reverse',
  },
  top: {
    position: 'absolute',
    pointerEvents: 'box-none',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  search: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  filters: {
    gap: spacing.sm,
    paddingVertical: 2,
    paddingRight: spacing.md,
  },
  status: {
    alignSelf: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fabs: {
    position: 'absolute',
    pointerEvents: 'box-none',
    right: spacing.md,
    bottom: spacing.xl,
    alignItems: 'flex-end',
    gap: spacing.md,
  },
  addButton: {
    minHeight: HIT_TARGET + 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
  },
  panel: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  panelWide: {
    width: 400,
    borderTopWidth: 0,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  panelHeader: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
  },
  list: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.sm,
  },
  listHeader: {
    gap: spacing.sm,
  },
  visit: {
    padding: spacing.md,
    borderRadius: radius.lg,
    gap: spacing.sm,
  },
  visitActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  prompt: {
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    gap: spacing.sm,
  },
});
