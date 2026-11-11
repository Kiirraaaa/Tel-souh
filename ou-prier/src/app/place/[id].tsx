import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  Banner,
  Button,
  Card,
  Chip,
  EmptyState,
  Icon,
  ListRow,
  LoadingIndicator,
  RowDivider,
  Screen,
  Text,
} from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
import { PlacesMap, getDefaultTiles, placesToMarkers, type MapColors } from '@/features/map';
import { trustLevel, withDistance } from '@/features/places/logic';
import { usePlaces } from '@/features/places/PlacesProvider';
import {
  AMENITY_ICONS,
  CATEGORY_ICONS,
  TRUST_ICONS,
  TRUST_TONES,
  amenityKey,
  categoryKey,
  needsLegalCaution,
  placeColor,
  placeTitle,
  trustKey,
} from '@/features/places/presentation';
import { isPlaceError, type Place } from '@/features/places/types';
import { qiblaBearing, reachability } from '@/features/prayer/prayer-times';
import { usePrayerStatus } from '@/features/prayer/usePrayerStatus';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { confirmAsync, directionsUrl, openLink, publicMapUrl, shareText } from '@/lib/actions';
import { APP_URL } from '@/lib/config';
import { leaveScreen } from '@/lib/navigation';
import { radius, spacing, useTheme } from '@/theme';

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
      setError(`errors.${isPlaceError(cause) ? cause.code : 'unknown'}`);
    } finally {
      setBusy(false);
    }
  }, []);

  if (state === 'loading') {
    return (
      <Screen>
        <LoadingIndicator label={t('common.loading')} />
      </Screen>
    );
  }
  if (!place || state === 'missing') {
    return (
      <Screen>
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
  const contributed = place.source !== 'osm';
  const fromDevice = location.source === 'device';
  const entry = withDistance([place], location.effective, settings.walkingSpeedKmh)[0];
  const running = fromDevice ? live.status?.current : null;
  const reach =
    running && live.minutesRemaining != null && entry.walkMinutes != null
      ? reachability(entry.walkMinutes, live.minutesRemaining)
      : null;
  const lastConfirmed = ago(place.lastConfirmedAt);

  const onDirections = () => {
    update({ pendingVisit: { placeId: place.id, placeName: title, at: new Date().toISOString() } });
    void openLink(directionsUrl(place));
  };

  const onShare = async () => {
    const link = APP_URL ? `${APP_URL}/place/${encodeURIComponent(place.id)}` : publicMapUrl(place);
    const outcome = await shareText(`${t('place.shareText', { name: title })}\n${link}`);
    if (outcome === 'copied') setNotice(link);
  };

  const onToggleConfirmed = () =>
    run(async () => {
      setPlace(await places.setConfirmed(place.id, !place.confirmedByMe));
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

  return (
    <Screen
      testID="place-screen"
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
      <Stack.Screen options={{ title, headerTitle: '' }} />

      <View style={styles.header}>
        <View style={[styles.badge, { backgroundColor: colors[placeColor(place)] }]}>
          <Icon name={CATEGORY_ICONS[place.category]} size={26} rawColor="#FFFFFF" />
        </View>
        <View style={styles.headerTexts}>
          <Text variant="title" accessibilityRole="header" testID="place-title">
            {title}
          </Text>
          <Text variant="small" color="textSecondary">
            {t(categoryKey(place.category))}
          </Text>
        </View>
      </View>

      <View style={styles.chips}>
        <Chip label={t(trustKey(level))} icon={TRUST_ICONS[level]} tone={TRUST_TONES[level]} />
        {place.ownerConsent ? (
          <Chip label={t('trust.ownerConsent')} icon="handshake-outline" tone="primary" />
        ) : null}
      </View>

      {contributed && place.source === 'community' ? (
        <Text variant="small" color="textSecondary" testID="confirmations">
          {t('trust.confirmations', { count: place.confirmations })}
          {lastConfirmed ? ` · ${t('trust.lastConfirmed', { ago: lastConfirmed })}` : ''}
        </Text>
      ) : null}
      {level === 'stale' ? <Banner tone="warning" message={t('trust.staleHint')} /> : null}
      {level === 'hidden' ? (
        <Banner tone="warning" message={t('trust.hiddenHint')} testID="hidden-notice" />
      ) : null}
      {level === 'new' && !place.mine ? <Banner tone="info" message={t('trust.newHint')} /> : null}

      {entry.meters != null && entry.walkMinutes != null ? (
        <Card tone={reach === 'too_far' ? 'warning' : 'primary'}>
          <View style={styles.reachRow}>
            <Icon name="walk" size={24} color={reach === 'too_far' ? 'warning' : 'onPrimarySoft'} />
            <View style={styles.headerTexts}>
              <Text variant="bodyStrong" color={reach === 'too_far' ? 'warning' : 'onPrimarySoft'}>
                {t('place.distanceLine', {
                  distance: distance(entry.meters),
                  duration: duration(Math.max(1, entry.walkMinutes)),
                })}
              </Text>
              {reach && running ? (
                <Text variant="small" color={reach === 'too_far' ? 'warning' : 'onPrimarySoft'}>
                  {reach === 'comfortable'
                    ? t('map.reachComfortable')
                    : reach === 'tight'
                      ? t('map.reachTight')
                      : t('map.reachTooFar', { prayer: t(`prayer.${running.name}`) })}
                  {live.minutesRemaining != null
                    ? ` · ${t('prayer.nowTitle', { prayer: t(`prayer.${running.name}`) })}, ${t('prayer.remaining', { duration: duration(live.minutesRemaining) })}`
                    : ''}
                </Text>
              ) : null}
            </View>
          </View>
        </Card>
      ) : null}

      <View style={[styles.map, { borderColor: colors.border }]}>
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

      {error ? <Banner tone="danger" message={t(error)} /> : null}
      {notice ? <Banner tone="success" message={notice} /> : null}

      {(place.source === 'community' && !place.mine) || place.source === 'device' ? (
        <View style={styles.confirm}>
          <Button
            title={place.confirmedByMe ? t('place.prayedHereDone') : t('place.prayedHere')}
            icon={place.confirmedByMe ? 'check-circle' : 'hands-pray'}
            variant={place.confirmedByMe ? 'secondary' : 'primary'}
            loading={busy}
            fullWidth
            onPress={() => void onToggleConfirmed()}
            testID="prayed-here"
          />
          {place.source === 'community' ? (
            <Text variant="caption" color="textMuted" align="center">
              {t('place.prayedHereHint')}
            </Text>
          ) : null}
        </View>
      ) : null}
      {place.mine && place.source === 'community' ? (
        <Text variant="small" color="textSecondary">
          {t('place.mineNote')}
        </Text>
      ) : null}

      <Card>
        <View style={styles.section}>
          <Text variant="smallStrong" color="textSecondary">
            {t('place.access')}
          </Text>
          <Text variant="body" testID="place-notes">
            {place.notes ?? t('place.noDetails')}
          </Text>
          {place.amenities.length > 0 ? (
            <View style={styles.chips}>
              {place.amenities.map((amenity) => (
                <Chip
                  key={amenity}
                  label={t(amenityKey(amenity))}
                  icon={AMENITY_ICONS[amenity]}
                  tone="neutral"
                />
              ))}
            </View>
          ) : null}
        </View>
      </Card>

      {needsLegalCaution(place.category) ? (
        <Banner tone="warning" message={t('place.legalCaution')} />
      ) : null}

      <Card padded={false}>
        {place.address ? (
          <>
            <ListRow icon="map-marker" title={place.address} subtitle={t('place.address')} />
            <RowDivider />
          </>
        ) : null}
        {place.hours ? (
          <>
            <ListRow icon="clock-outline" title={place.hours} subtitle={t('place.hours')} />
            <RowDivider />
          </>
        ) : null}
        <ListRow
          icon="compass-outline"
          title={t('place.qibla', { bearing: bearing(qiblaBearing(place)) })}
        />
        {place.website ? (
          <>
            <RowDivider />
            <ListRow
              icon="web"
              title={t('place.website')}
              onPress={() => void openLink(place.website ?? '')}
            />
          </>
        ) : null}
      </Card>

      {contributed ? (
        <Card tone="alt">
          <View style={styles.section}>
            <Text variant="smallStrong">{t('place.etiquetteTitle')}</Text>
            <Text variant="small" color="textSecondary">
              {t('place.etiquette')}
            </Text>
          </View>
        </Card>
      ) : null}

      <Card padded={false}>
        <ListRow
          icon="share-variant"
          title={t('place.share')}
          onPress={() => void onShare()}
          testID="share"
        />
        {place.mine ? (
          <>
            <RowDivider />
            <ListRow
              icon="pencil"
              title={t('common.edit')}
              onPress={() => router.push({ pathname: '/add', params: { id: place.id } })}
              testID="edit-place"
            />
            <RowDivider />
            <ListRow
              icon="delete-outline"
              title={t('common.delete')}
              destructive
              onPress={() => void onDelete()}
              testID="delete-place"
            />
          </>
        ) : (
          <>
            <RowDivider />
            <ListRow
              icon="eye-off-outline"
              title={t('place.hide')}
              onPress={onHide}
              testID="hide-place"
            />
          </>
        )}
        {place.source === 'community' && !place.mine ? (
          <>
            <RowDivider />
            <ListRow
              icon="flag-outline"
              title={t('place.report')}
              onPress={() => router.push({ pathname: '/report/[id]', params: { id: place.id } })}
              testID="report-place"
            />
          </>
        ) : null}
      </Card>

      {place.source === 'community' && !place.mine ? (
        <View style={styles.owner}>
          <Text variant="small" color="textSecondary">
            {t('place.ownerQuestion')}
          </Text>
          <Button
            title={t('place.ownerAction')}
            variant="ghost"
            onPress={() =>
              router.push({ pathname: '/report/[id]', params: { id: place.id, owner: '1' } })
            }
            testID="owner-removal"
          />
        </View>
      ) : null}

      {place.source === 'osm' ? (
        <View style={styles.section}>
          <Text variant="caption" color="textMuted">
            {t('place.osmSource')}
          </Text>
          {place.osmUrl ? (
            <Button
              title={t('place.viewOnOsm')}
              variant="ghost"
              icon="open-in-new"
              onPress={() => void openLink(place.osmUrl ?? '')}
            />
          ) : null}
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  headerTexts: {
    flex: 1,
    gap: 2,
  },
  badge: {
    width: 52,
    height: 52,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  reachRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  map: {
    height: 180,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  confirm: {
    gap: spacing.xs,
  },
  section: {
    gap: spacing.sm,
  },
  owner: {
    alignItems: 'center',
    gap: spacing.xs,
  },
});
