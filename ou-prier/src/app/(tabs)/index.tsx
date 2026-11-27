import { Redirect, router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FilterChips } from '@/components/map/FilterChips';
import { MapControls } from '@/components/map/MapControls';
import { MapSheet } from '@/components/map/MapSheet';
import { MapStatusPill } from '@/components/map/MapStatusPill';
import { PlaceCard, PlaceCardDetails } from '@/components/map/PlaceCard';
import { SearchField } from '@/components/map/SearchField';
import {
  COLLAPSED,
  FULL,
  HALF,
  dimOpacity,
  isWideLayout,
  mapInsetFor,
  sheetHeights,
  type SheetIndex,
} from '@/components/map/sheet-logic';
import { insetOfView, needsRecentre, visibleCenter } from '@/components/map/viewport';
import { useTabBottomInset } from '@/components/navigation/tab-insets';
import { PlaceRow } from '@/components/PlaceRow';
import { PrayerBanner } from '@/components/PrayerBanner';
import {
  Banner,
  Button,
  EmptyState,
  Icon,
  IconTile,
  InsetGroup,
  PressableScale,
  SkeletonRow,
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
  type PlaceWithDistance,
  visitFollowUp,
} from '@/features/places/logic';
import { openDirections, sharePlace } from '@/features/places/place-actions';
import { usePlaces } from '@/features/places/PlacesProvider';
import { placeTitle } from '@/features/places/presentation';
import { isPlaceError } from '@/features/places/types';
import { usePrayerStatus } from '@/features/prayer/usePrayerStatus';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { boundsContain, scaleBounds, type LatLng } from '@/lib/geo';
import { haptics } from '@/lib/haptics';
import { radius, rounded, spacing, useTheme } from '@/theme';

const MAX_ROWS = 60;
const TILES = getDefaultTiles();
/** Wait for the map to settle before asking the free data services for a new area. */
const LOAD_DEBOUNCE_MS = 700;
const VISIT_PROMPT_AFTER_MS = 10 * 60_000;
const VISIT_PROMPT_UNTIL_MS = 3 * 86_400_000;

/** Floating buttons: 48 pt circles. */
const CONTROL_SIZE = 48;
/** Wide screens: the side panel. */
const PANEL_WIDTH = 380;
const PANEL_MARGIN = spacing.lg;
/** Where a row's text starts, after its round badge: separators start there. */
const ROW_TEXT_INSET = spacing.md + 40 + spacing.md;

export default function MapScreen() {
  const { settings, resolved, ready, update } = useSettings();
  const location = useLocation();
  const places = usePlaces();
  const live = usePrayerStatus();
  const { colors, scheme } = useTheme();
  const { t, lang } = useI18n();
  const insets = useSafeAreaInsets();
  // What the tab bar and the home indicator cover at the bottom of this screen.
  const bottomInset = useTabBottomInset();
  const window = useWindowDimensions();

  const map = useRef<PlacesMapHandle>(null);
  const [region, setRegion] = useState<MapRegion | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<PlaceFilter>(NO_FILTER);
  const [tilesFailed, setTilesFailed] = useState(false);
  /** What to say after the answer to "were you able to pray there?", for a few seconds. */
  const [visitNotice, setVisitNotice] = useState<'thanks' | 'noted' | 'failed' | null>(null);
  const [answering, setAnswering] = useState(false);
  /**
   * The link sharing copied (browsers without a share sheet), with the place it is for: the
   * share may finish after another place was selected, and must not show on that one's card.
   */
  const [copied, setCopied] = useState<{ placeId: string; link: string } | null>(null);

  /* ---- Layout: a bottom sheet on phones, a side panel on wide screens ---- */
  // The map tab's own size (on iPhone it runs behind the tab bar, so it is the window's).
  const [screen, setScreen] = useState({ width: window.width, height: window.height });
  const onScreenLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    // A screen covered by another one may be laid out at size 0 (web): keep the real size.
    if (width < 100 || height < 100) return;
    setScreen((current) =>
      current.width === width && current.height === height ? current : { width, height },
    );
  }, []);
  const wide = isWideLayout(screen.width);
  const heights = useMemo(
    () =>
      sheetHeights({
        screenHeight: screen.height,
        topInset: insets.top,
        bottomInset,
      }),
    [screen.height, insets.top, bottomInset],
  );
  const [sheetIndex, setSheetIndex] = useState<SheetIndex>(HALF);
  /** The sheet's visible height on the UI thread (floating buttons, shade over the map). */
  const sheetPosition = useSharedValue(heights[HALF]);
  // The map hears about the detent the sheet rests at, never about every frame.
  const mapInset = wide ? 0 : mapInsetFor(heights, sheetIndex);

  /** Where the floating buttons end, to move them only if the sheet would cover them. */
  const [controlsRowTop, setControlsRowTop] = useState(0);
  const [controlsHeight, setControlsHeight] = useState(CONTROL_SIZE * 2 + spacing.md);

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
  /** The latest region, for decisions taken in effects (not for rendering). */
  const lastRegion = useRef<MapRegion | null>(null);
  const onRegionChange = useCallback(
    (next: MapRegion) => {
      lastRegion.current = next;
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

  // Every settings write gives a new `hiddenPlaceIds` array: depend on what it contains, so
  // that the markers are not rebuilt and sent to the map again for nothing.
  const hiddenKey = settings.hiddenPlaceIds.join('\n');
  const hiddenIds = useMemo(() => (hiddenKey ? hiddenKey.split('\n') : []), [hiddenKey]);
  const shown = useMemo(
    () => filterPlaces(places.places, filter, hiddenIds),
    [places.places, filter, hiddenIds],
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

  /* ---- Selecting a marker shows its card; the map keeps it in sight above the sheet ---- */
  const onMarkerPress = useCallback(
    (id: string) => {
      if (id !== selectedId) haptics.selection();
      setSelectedId(id);
      setCopied(null);
      setSheetIndex((current) => (current === COLLAPSED ? HALF : current));
    },
    [selectedId],
  );
  const deselect = useCallback(() => {
    setSelectedId(null);
    setCopied(null);
  }, []);

  // Asking for directions (from the place card, or from the place's page opened from it)
  // closes the card: "were you able to pray there?" lives at the top of the list, which the
  // card hides, and the person comes back to the map to find it there.
  const visitAt = settings.pendingVisit?.at ?? null;
  const [seenVisitAt, setSeenVisitAt] = useState(visitAt);
  if (visitAt !== seenVisitAt) {
    setSeenVisitAt(visitAt);
    if (visitAt != null && selectedId != null) {
      setSelectedId(null);
      setCopied(null);
    }
  }

  // What the recentring below needs to know about the layout, read when a place is selected
  // but never a reason to move the map by itself: moving the sheet or resizing the window
  // afterwards must leave the map where the person put it. Updated before the effect below
  // runs (effects run in order).
  const layout = useRef({ mapInset, controlsRowTop, width: screen.width, height: screen.height });
  useEffect(() => {
    layout.current = { mapInset, controlsRowTop, width: screen.width, height: screen.height };
  });

  // After the render that shows the card: the map was told the new inset first (its effects
  // run before this one), and `mapInset` is already the height the sheet is about to have (a
  // tap with the sheet collapsed raises it in the same render), so the place lands in the
  // part the sheet leaves visible.
  const selectedLat = selectedEntry?.place.lat;
  const selectedLng = selectedEntry?.place.lng;
  // A place the user just tapped is usually in view: the map moves only if the sheet (or the
  // controls at the top) would hide it. Runs when the selection changes, and only then.
  useEffect(() => {
    if (selectedId == null || selectedLat == null || selectedLng == null) return;
    const point = { lat: selectedLat, lng: selectedLng };
    const view = lastRegion.current;
    const { width, height, mapInset: inset, controlsRowTop: topClear } = layout.current;
    if (view && !needsRecentre(point, view, { width, height }, inset, topClear)) return;
    map.current?.flyTo(point);
  }, [selectedId, selectedLat, selectedLng]);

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
      // Without a long press: the middle of what the user sees, above the sheet.
      const target =
        position ??
        (region
          ? visibleCenter(
              region,
              { width: screen.width, height: screen.height },
              insetOfView(region.coveredBottom, mapInset),
            )
          : null) ??
        effective;
      router.push({
        pathname: '/add',
        params: target ? { lat: String(target.lat), lng: String(target.lng) } : {},
      });
    },
    [region, effective, screen.width, screen.height, mapInset],
  );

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

  const dimStyle = useAnimatedStyle(() => ({
    opacity: dimOpacity(sheetPosition.get(), heights),
  }));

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

  const searchLabel = settings.manualLocation
    ? t('map.manualLocation', { label: settings.manualLocation.label })
    : t('map.search');

  /* ---- The content of the sheet (or of the side panel) ---- */

  const listHeader = (
    <View style={styles.listHeader}>
      {askVisit && visit ? (
        <View style={[styles.card, { backgroundColor: colors.surface }]}>
          <Text variant="headline">{t('map.visitQuestion', { name: visit.placeName })}</Text>
          <View style={styles.cardActions}>
            <Button
              title={t('common.yes')}
              variant="tinted"
              loading={answering}
              onPress={() => void answerVisit(true)}
              testID="visit-yes"
            />
            <Button
              title={t('common.no')}
              variant="tinted"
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
        <View style={[styles.card, { backgroundColor: colors.surface }]} testID="location-prompt">
          <View style={styles.cardTitle}>
            <IconTile icon="crosshairs-gps" color="primary" />
            <Text variant="headline" style={styles.flex}>
              {t('map.locationTitle')}
            </Text>
          </View>
          <Text variant="subhead" color="textSecondary">
            {location.status === 'denied' && !location.canAskAgain
              ? t('map.locationDenied')
              : t('map.locationBody')}
          </Text>
          <View style={styles.cardActions}>
            {location.status !== 'unavailable' && location.canAskAgain ? (
              <Button
                title={t('map.locationAllow')}
                icon="crosshairs-gps"
                variant="tinted"
                onPress={() => void location.request()}
                testID="allow-location"
              />
            ) : null}
            <Button
              title={t('map.locationChooseCity')}
              variant="tinted"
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
        <Text variant="footnote" color="textSecondary" style={styles.note}>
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

      {entries.length > 0 ? (
        <Text
          variant="title3"
          accessibilityRole="header"
          style={styles.sectionTitle}
          testID="place-count">
          {t('map.nearby', { count: entries.length })}
        </Text>
      ) : null}
    </View>
  );

  // Placeholders while nothing can be shown yet; otherwise the empty states.
  const listEmpty =
    places.region.loading || !region ? (
      <View
        style={[styles.skeletons, { backgroundColor: colors.surface }]}
        accessibilityRole="progressbar"
        accessibilityLabel={t('map.loading')}
        testID="places-loading">
        <SkeletonRow />
        <SkeletonRow />
        <SkeletonRow />
      </View>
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

  const listFooter = (
    <View style={styles.listFooter}>
      <InsetGroup footer={t('map.osmCredit')}>
        <PressableScale
          onPress={() => addAt(null)}
          scale={false}
          dim={false}
          accessibilityRole="button"
          accessibilityLabel={t('map.add')}
          testID="add-place-row"
          style={styles.addRow}
          pressedStyle={{ backgroundColor: colors.fillStrong }}>
          <Icon name="map-marker-plus-outline" size={22} color="primary" />
          <Text variant="body" color="primary">
            {t('map.add')}
          </Text>
        </PressableScale>
      </InsetGroup>
    </View>
  );

  // Below the visible part of the sheet the list goes on: pad it so its end can be scrolled
  // into view at every detent (and above the tab bar on iPhone).
  const hiddenBelow = wide ? 0 : heights[FULL] - heights[sheetIndex];
  const showCard = selectedEntry != null;

  const list = (
    <View
      style={[styles.flex, showCard && styles.listUnderCard]}
      pointerEvents={showCard ? 'none' : 'auto'}
      aria-hidden={showCard}>
      <FlatList
        data={entries}
        keyExtractor={(entry) => entry.place.id}
        renderItem={({ item, index }) => (
          <PlaceRow
            entry={item}
            running={running}
            position={
              entries.length === 1
                ? 'single'
                : index === 0
                  ? 'first'
                  : index === entries.length - 1
                    ? 'last'
                    : 'middle'
            }
            onPress={() => openPlace(item.place.id)}
            testID={`place-row-${item.place.id}`}
          />
        )}
        ItemSeparatorComponent={RowSeparator}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={entries.length > 0 ? listFooter : undefined}
        contentContainerStyle={[
          styles.list,
          { paddingBottom: hiddenBelow + (wide ? 0 : bottomInset) + spacing.xl },
        ]}
        keyboardShouldPersistTaps="handled"
        accessibilityLabel={placeListLabel(entries, t)}
      />
    </View>
  );

  const card = selectedEntry ? (
    <PlaceCard
      entry={selectedEntry}
      running={running}
      copiedLink={copied?.placeId === selectedEntry.place.id ? copied.link : null}
      // Recording the visit closes this card (see `seenVisitAt` above).
      onDirections={() =>
        openDirections(selectedEntry.place, placeTitle(selectedEntry.place, t), update)
      }
      onDetails={() => openPlace(selectedEntry.place.id)}
      onShare={() => {
        const { place } = selectedEntry;
        const title = placeTitle(place, t);
        // The answer is kept with the place it is for; the card shows it only on that place.
        void sharePlace(place, t('place.shareText', { name: title })).then((link) =>
          setCopied((current) =>
            link ? { placeId: place.id, link } : current?.placeId === place.id ? null : current,
          ),
        );
      }}
      onClose={deselect}
    />
  ) : null;

  // The place's details scroll under the card (which stays the sheet's drag handle), over the
  // list, which keeps its place for when the card closes.
  const body = (
    <View style={styles.flex}>
      {list}
      {selectedEntry ? (
        <PlaceCardDetails
          place={selectedEntry.place}
          bottomPadding={hiddenBelow + (wide ? 0 : bottomInset) + spacing.xl}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </View>
  );

  const header = card ?? (
    <View style={styles.sheetHeader}>
      <View style={styles.searchRow}>
        <SearchField
          label={searchLabel}
          onPress={() => router.push('/search')}
          testID="open-search"
        />
      </View>
      <FilterChips filter={filter} onChange={setFilter} />
    </View>
  );

  const status = statusMessage ? (
    <MapStatusPill
      message={statusMessage}
      busy={places.region.loading && !places.region.tooLarge}
    />
  ) : null;

  const controls = (
    <MapControls
      sheet={
        wide
          ? null
          : {
              position: sheetPosition,
              heights,
              screenHeight: screen.height,
              controlsBottom: controlsRowTop + controlsHeight,
              maxLift: Math.max(0, controlsRowTop - insets.top - spacing.sm),
              hidden: sheetIndex === FULL,
            }
      }
      locateLabel={t('map.locate')}
      addLabel={t('map.add')}
      onLocate={() => void onLocate()}
      onAdd={() => addAt(null)}
      onLayout={(event) => setControlsHeight(event.nativeEvent.layout.height)}
    />
  );

  return (
    <View
      style={[styles.flex, styles.root, { backgroundColor: colors.surfaceAlt }]}
      onLayout={onScreenLayout}
      testID="map-screen">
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
        bottomInset={mapInset}
        systemBars={{ top: insets.top, bottom: bottomInset }}
        onRegionChange={onRegionChange}
        onMarkerPress={onMarkerPress}
        onMapPress={deselect}
        onLongPress={addAt}
        onTileError={() => setTilesFailed(true)}
        style={StyleSheet.absoluteFill}
      />

      {wide ? null : (
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.dim, dimStyle]}
        />
      )}

      <View
        pointerEvents="box-none"
        style={[
          styles.top,
          wide
            ? { left: PANEL_MARGIN * 2 + PANEL_WIDTH, paddingTop: PANEL_MARGIN }
            : { paddingTop: insets.top + spacing.sm },
        ]}>
        <View pointerEvents="box-none" style={wide ? styles.topWide : styles.topPhone}>
          <View pointerEvents="box-none" style={wide ? styles.pillColumnWide : undefined}>
            <PrayerBanner live={live} onPress={() => router.navigate('/prayers')} />
            {wide && status ? <View style={styles.statusWide}>{status}</View> : null}
          </View>
          {wide ? controls : null}
        </View>
        {wide ? null : (
          <View
            pointerEvents="box-none"
            style={styles.underPill}
            onLayout={(event) => setControlsRowTop(event.nativeEvent.layout.y)}>
            <View pointerEvents="box-none" style={styles.statusSlot}>
              {status}
            </View>
            {controls}
          </View>
        )}
      </View>

      {wide ? (
        <View style={[styles.panel, { backgroundColor: colors.background }]} testID="places-panel">
          <View style={styles.panelTop}>{header}</View>
          {body}
        </View>
      ) : (
        <MapSheet
          heights={heights}
          index={sheetIndex}
          onIndexChange={setSheetIndex}
          position={sheetPosition}
          header={header}
          testID="places-sheet">
          {body}
        </MapSheet>
      )}
    </View>
  );
}

/** Hairline between two rows of the list, starting where their text starts. */
function RowSeparator() {
  const { colors } = useTheme();
  return (
    <View style={{ backgroundColor: colors.surface }}>
      <View style={[styles.separator, { backgroundColor: colors.separator }]} />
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
  root: {
    overflow: 'hidden',
  },
  dim: {
    backgroundColor: '#000000',
  },
  top: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: spacing.screen,
    gap: spacing.sm,
  },
  topPhone: {},
  topWide: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  pillColumnWide: {
    flex: 1,
    maxWidth: 440,
    gap: spacing.sm,
  },
  statusWide: {
    alignItems: 'flex-start',
  },
  underPill: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  statusSlot: {
    flex: 1,
    alignItems: 'center',
    // Balances the column of buttons so that the pill sits in the middle of the screen.
    paddingLeft: CONTROL_SIZE + spacing.sm,
  },
  panel: {
    position: 'absolute',
    left: PANEL_MARGIN,
    top: PANEL_MARGIN,
    bottom: PANEL_MARGIN,
    width: PANEL_WIDTH,
    ...rounded(radius.xl),
    overflow: 'hidden',
    boxShadow: '0 8px 32px rgba(0,0,0,0.16), 0 1px 3px rgba(0,0,0,0.08)',
  },
  panelTop: {
    paddingTop: spacing.lg,
  },
  sheetHeader: {
    gap: spacing.sm,
    paddingBottom: spacing.xs,
  },
  searchRow: {
    paddingHorizontal: spacing.screen,
  },
  listUnderCard: {
    opacity: 0,
  },
  list: {
    paddingHorizontal: spacing.screen,
    paddingTop: spacing.xs,
  },
  listHeader: {
    gap: spacing.md,
  },
  sectionTitle: {
    paddingHorizontal: spacing.xs,
    paddingTop: spacing.xs,
    paddingBottom: spacing.sm,
  },
  note: {
    paddingHorizontal: spacing.xs,
  },
  card: {
    padding: spacing.lg,
    ...rounded(radius.lg),
    gap: spacing.sm,
  },
  cardTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  cardActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  skeletons: {
    ...rounded(radius.lg),
    overflow: 'hidden',
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: ROW_TEXT_INSET,
  },
  listFooter: {
    paddingTop: spacing.xl,
  },
  addRow: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
  },
});
