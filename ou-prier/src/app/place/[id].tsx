import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { use, useCallback, useMemo, useRef, useState } from 'react';
import {
  Platform,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { GLASS_CHROME } from '@/components/navigation/chrome';
import { reachInfo } from '@/components/PlaceRow';
import { HeaderShareButton } from '@/components/place/HeaderShareButton';
import { InlineNote } from '@/components/place/InlineNote';
import { PlaceSkeleton } from '@/components/place/PlaceSkeleton';
import { PrayedHereButton } from '@/components/place/PrayedHereButton';
import {
  celebratesConfirmation,
  placeMetaLine,
  reachTone,
  titleCovered,
} from '@/components/place/place-logic';
import {
  Button,
  Chip,
  EmptyState,
  InsetGroup,
  ListRow,
  RowDivider,
  Screen,
  SectionFooter,
  Text,
} from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
import { PlacesMap, getDefaultTiles, placesToMarkers, type MapColors } from '@/features/map';
import { trustLevel, withDistance } from '@/features/places/logic';
import { openDirections, sharePlace } from '@/features/places/place-actions';
import { usePlaces } from '@/features/places/PlacesProvider';
import {
  AMENITY_ICONS,
  TRUST_ICONS,
  TRUST_TONES,
  amenityKey,
  categoryKey,
  needsLegalCaution,
  placeTitle,
  trustKey,
} from '@/features/places/presentation';
import { isPlaceError, type Place } from '@/features/places/types';
import { qiblaBearing } from '@/features/prayer/prayer-times';
import { usePrayerStatus } from '@/features/prayer/usePrayerStatus';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { confirmAsync, openLink } from '@/lib/actions';
import { haptics } from '@/lib/haptics';
import { leaveScreen } from '@/lib/navigation';
import { radius, rounded, spacing, useTheme } from '@/theme';

const TILES = getDefaultTiles();

export default function PlaceScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const places = usePlaces();
  const location = useLocation();
  const live = usePrayerStatus();
  const { settings, update } = useSettings();
  const { colors, scheme } = useTheme();
  const { t, lang, distance, duration, ago, bearing } = useI18n();

  const { getCached, fetchPlace } = places;
  const [place, setPlace] = useState<Place | null>(() => getCached(id) ?? null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>(place ? 'ready' : 'loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The navigation bar shows the place's name once the name itself has scrolled out of view
  // (as the App Store does). One state change each time that line is crossed, nothing more.
  const headerHeight = use(HeaderHeightContext) ?? 0;
  // iOS 26 draws its glass bar over the content: the scroll offset at rest is minus its height.
  const barOverlap = Platform.OS === 'ios' && GLASS_CHROME ? headerHeight : 0;
  const titleBlockTop = useRef(0);
  const nameBottom = useRef(0);
  const nameInBar = useRef(false);
  const [titleInBar, setTitleInBar] = useState(false);
  const onTitleBlockLayout = useCallback((event: LayoutChangeEvent) => {
    titleBlockTop.current = event.nativeEvent.layout.y;
  }, []);
  const onNameLayout = useCallback((event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    nameBottom.current = y + height;
  }, []);
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const covered = titleCovered(
        event.nativeEvent.contentOffset.y,
        barOverlap,
        nameBottom.current > 0 ? titleBlockTop.current + nameBottom.current : 0,
      );
      if (covered === nameInBar.current) return;
      nameInBar.current = covered;
      setTitleInBar(covered);
    },
    [barOverlap],
  );

  // Show what is in memory at once, then refresh from the source each time the page comes
  // into view (confirmations may have changed, or the place was just edited).
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      fetchPlace(id)
        .then((fresh) => {
          if (cancelled) return;
          if (fresh) {
            setPlace(fresh);
            setState('ready');
          } else {
            setState((current) => (current === 'loading' ? 'missing' : current));
          }
        })
        .catch(() => {
          // Offline: keep showing the copy in memory if there is one.
          if (!cancelled) setState((current) => (current === 'loading' ? 'missing' : current));
        });
      return () => {
        cancelled = true;
      };
    }, [id, fetchPlace]),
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
  const markers = useMemo(() => (place ? placesToMarkers([place]) : []), [place]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      haptics.error();
      setError(`errors.${isPlaceError(cause) ? cause.code : 'unknown'}`);
    } finally {
      setBusy(false);
    }
  }, []);

  if (state === 'loading') {
    return (
      <Screen>
        <PlaceSkeleton label={t('common.loading')} />
      </Screen>
    );
  }
  if (!place || state === 'missing') {
    return (
      <Screen contentStyle={styles.centred}>
        <EmptyState
          icon="map-marker"
          title={t('place.notFoundTitle')}
          message={t('place.notFoundBody')}
          actionLabel={t('place.backToMap')}
          onAction={leaveScreen}
          testID="place-missing"
        />
      </Screen>
    );
  }

  const title = placeTitle(place, t);
  const level = trustLevel(place);
  const fromDevice = location.source === 'device';
  const entry = withDistance([place], location.effective, settings.walkingSpeedKmh)[0];
  const running = fromDevice ? live.status?.current : null;
  const { reach, label: reachLabel } = reachInfo(
    entry.walkMinutes,
    running && live.minutesRemaining != null
      ? { prayer: running.name, minutesLeft: live.minutesRemaining }
      : null,
    t,
  );
  const lastConfirmed = ago(place.lastConfirmedAt);
  const meta = placeMetaLine({
    named: place.name.trim().length > 0,
    kind: t(categoryKey(place.category)),
    distance: entry.meters != null ? distance(entry.meters) : null,
    walk:
      entry.walkMinutes != null
        ? t('map.walk', { duration: duration(Math.max(1, entry.walkMinutes)) })
        : null,
  });
  const confirmable = (place.source === 'community' && !place.mine) || place.source === 'device';
  const othersCommunity = place.source === 'community' && !place.mine;

  const onDirections = () => openDirections(place, title, update);

  const onShare = async () => {
    const copied = await sharePlace(place, t('place.shareText', { name: title }));
    if (copied) setNotice(copied);
  };

  const onToggleConfirmed = () =>
    run(async () => {
      const updated = await places.setConfirmed(place.id, !place.confirmedByMe);
      if (celebratesConfirmation(place.confirmedByMe, updated.confirmedByMe)) haptics.success();
      setPlace(updated);
    });

  const onHide = () => {
    update({
      hiddenPlaceIds: [
        ...settings.hiddenPlaceIds.filter((hidden) => hidden !== place.id),
        place.id,
      ],
    });
    leaveScreen();
  };

  const onDelete = async () => {
    const confirmed = await confirmAsync({
      title: t('place.deleteTitle'),
      message: t('place.deleteBody'),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!confirmed) return;
    await run(async () => {
      await places.remove(place.id);
      leaveScreen();
    });
  };

  const infoRows = [
    place.address ? (
      <ListRow
        key="address"
        icon="map-marker"
        title={place.address}
        subtitle={t('place.address')}
      />
    ) : null,
    place.hours ? (
      <ListRow key="hours" icon="clock-outline" title={place.hours} subtitle={t('place.hours')} />
    ) : null,
    <ListRow
      key="qibla"
      icon="compass-outline"
      title={t('place.qibla', { bearing: bearing(qiblaBearing(place)) })}
    />,
    place.website ? (
      <ListRow
        key="website"
        icon="web"
        title={t('place.website')}
        onPress={() => void openLink(place.website ?? '')}
      />
    ) : null,
  ].filter((row) => row != null);

  const actionRows = [
    ...(place.mine
      ? [
          <ListRow
            key="edit"
            icon="pencil"
            iconStyle="plain"
            title={t('common.edit')}
            onPress={() => router.push({ pathname: '/add', params: { id: place.id } })}
            testID="edit-place"
          />,
          <ListRow
            key="delete"
            icon="delete-outline"
            iconStyle="plain"
            title={t('common.delete')}
            destructive
            chevron={false}
            onPress={() => void onDelete()}
            testID="delete-place"
          />,
        ]
      : [
          <ListRow
            key="hide"
            icon="eye-off-outline"
            iconStyle="plain"
            title={t('place.hide')}
            chevron={false}
            onPress={onHide}
            testID="hide-place"
          />,
        ]),
    othersCommunity ? (
      <ListRow
        key="report"
        icon="flag-outline"
        iconStyle="plain"
        title={t('place.report')}
        onPress={() => router.push({ pathname: '/report/[id]', params: { id: place.id } })}
        testID="report-place"
      />
    ) : null,
  ].filter((row) => row != null);

  return (
    <Screen
      testID="place-screen"
      onScroll={onScroll}
      footer={
        <Button
          title={t('place.directions')}
          icon="directions"
          size="lg"
          fullWidth
          onPress={onDirections}
          testID="directions"
        />
      }>
      <Stack.Screen
        options={{
          title,
          headerTitle: titleInBar ? title : '',
          headerRight: () => (
            <HeaderShareButton label={t('place.share')} onPress={() => void onShare()} />
          ),
        }}
      />

      {/* Name, what it is and how far, how much to trust it. */}
      <View style={styles.titleBlock} onLayout={onTitleBlockLayout}>
        <View style={styles.titles}>
          <Text
            variant="title1"
            accessibilityRole="header"
            onLayout={onNameLayout}
            testID="place-title">
            {title}
          </Text>
          {meta ? (
            <Text variant="subhead" color="textSecondary" style={styles.tabular}>
              {meta}
            </Text>
          ) : null}
        </View>
        <View style={styles.chips}>
          <Chip label={t(trustKey(level))} icon={TRUST_ICONS[level]} tone={TRUST_TONES[level]} />
          {place.ownerConsent ? (
            <Chip label={t('trust.ownerConsent')} icon="handshake-outline" tone="primary" />
          ) : null}
        </View>
        {place.source === 'community' ? (
          <Text variant="footnote" color="textSecondary" testID="confirmations">
            {t('trust.confirmations', { count: place.confirmations })}
            {lastConfirmed ? ` · ${t('trust.lastConfirmed', { ago: lastConfirmed })}` : ''}
          </Text>
        ) : null}
      </View>

      {notice ? (
        <InlineNote tone="success" icon="check-circle-outline">
          {notice}
        </InlineNote>
      ) : null}

      {level === 'stale' ? (
        <InlineNote tone="warning" icon="alert-circle-outline">
          {t('trust.staleHint')}
        </InlineNote>
      ) : null}
      {level === 'hidden' ? (
        <InlineNote tone="warning" icon="eye-off-outline" testID="hidden-notice">
          {t('trust.hiddenHint')}
        </InlineNote>
      ) : null}
      {level === 'new' && !place.mine ? (
        <InlineNote tone="accent" icon="information-outline">
          {t('trust.newHint')}
        </InlineNote>
      ) : null}
      {place.mine && place.source === 'community' ? (
        <InlineNote tone="neutral" icon="check-circle-outline">
          {t('place.mineNote')}
        </InlineNote>
      ) : null}

      {/* Whether there is time to walk there before the running prayer ends: information. */}
      {reach && reachLabel && running ? (
        <InlineNote tone={reachTone(reach)} icon="walk" strong>
          {reachLabel}
          {live.minutesRemaining != null ? (
            <Text variant="subhead" color={reach === 'too_far' ? 'warning' : 'success'}>
              {` · ${t('prayer.nowTitle', { prayer: t(`prayer.${running.name}`) })}, ${t('prayer.remaining', { duration: duration(live.minutesRemaining) })}`}
            </Text>
          ) : null}
        </InlineNote>
      ) : null}

      <View style={[styles.map, { backgroundColor: colors.surfaceAlt }]}>
        <PlacesMap
          markers={markers}
          selectedId={place.id}
          userLocation={location.position}
          initialCenter={place}
          initialZoom={16}
          interactive={false}
          colorScheme={scheme}
          colors={mapColors}
          tiles={TILES}
          lang={lang}
        />
      </View>

      {error ? (
        <InlineNote tone="danger" icon="alert-circle-outline" alert>
          {t(error)}
        </InlineNote>
      ) : null}

      {confirmable ? (
        <View style={styles.confirm}>
          <PrayedHereButton
            confirmed={place.confirmedByMe}
            busy={busy}
            label={place.confirmedByMe ? t('place.prayedHereDone') : t('place.prayedHere')}
            onPress={() => void onToggleConfirmed()}
            testID="prayed-here"
          />
          {place.source === 'community' ? (
            <SectionFooter>{t('place.prayedHereHint')}</SectionFooter>
          ) : null}
        </View>
      ) : null}

      <InsetGroup
        header={t('place.access')}
        footer={
          place.source !== 'osm' ? (
            <>
              <Text variant="footnoteStrong" color="textSecondary">
                {t('place.etiquetteTitle')}
              </Text>
              {'\n'}
              {t('place.etiquette')}
            </>
          ) : undefined
        }>
        <View style={styles.notes}>
          <Text variant="body" color={place.notes ? 'text' : 'textSecondary'} testID="place-notes">
            {place.notes ?? t('place.noDetails')}
          </Text>
        </View>
      </InsetGroup>

      {place.amenities.length > 0 ? (
        <InsetGroup header={t('place.amenities')}>
          {place.amenities.map((amenity, index) => (
            <View key={amenity}>
              {index > 0 ? <RowDivider /> : null}
              <ListRow icon={AMENITY_ICONS[amenity]} title={t(amenityKey(amenity))} />
            </View>
          ))}
        </InsetGroup>
      ) : null}

      {needsLegalCaution(place.category) ? (
        <InlineNote tone="warning" icon="alert-outline">
          {t('place.legalCaution')}
        </InlineNote>
      ) : null}

      <InsetGroup header={t('place.info')}>
        {infoRows.map((row, index) => (
          <View key={row.key}>
            {index > 0 ? <RowDivider /> : null}
            {row}
          </View>
        ))}
      </InsetGroup>

      <InsetGroup>
        {actionRows.map((row, index) => (
          <View key={row.key}>
            {index > 0 ? <RowDivider /> : null}
            {row}
          </View>
        ))}
      </InsetGroup>

      {othersCommunity ? (
        <InsetGroup header={t('place.ownerQuestion')}>
          <ListRow
            icon="handshake-outline"
            iconStyle="plain"
            title={t('place.ownerAction')}
            onPress={() =>
              router.push({ pathname: '/report/[id]', params: { id: place.id, owner: '1' } })
            }
            testID="owner-removal"
          />
        </InsetGroup>
      ) : null}

      {place.source === 'osm' ? (
        place.osmUrl ? (
          <InsetGroup footer={t('place.osmSource')}>
            <ListRow
              icon="open-in-new"
              iconStyle="plain"
              title={t('place.viewOnOsm')}
              chevron={false}
              onPress={() => void openLink(place.osmUrl ?? '')}
            />
          </InsetGroup>
        ) : (
          <SectionFooter>{t('place.osmSource')}</SectionFooter>
        )
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  centred: {
    flex: 1,
    justifyContent: 'center',
  },
  titleBlock: {
    gap: spacing.md,
  },
  titles: {
    gap: spacing.xs,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  map: {
    height: 180,
    ...rounded(radius.lg),
    overflow: 'hidden',
  },
  confirm: {
    gap: 0,
  },
  notes: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
});
