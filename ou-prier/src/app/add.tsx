import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  Banner,
  Button,
  Card,
  Chip,
  IconButton,
  LoadingIndicator,
  Screen,
  SwitchRow,
  Text,
  TextField,
} from '@/components/ui';
import { defaultCenterForRegion } from '@/features/location/default-center';
import { useLocation } from '@/features/location/LocationProvider';
import { PlacesMap, getDefaultTiles, type MapColors, type PlacesMapHandle } from '@/features/map';
import { usePlaces } from '@/features/places/PlacesProvider';
import {
  AMENITY_ICONS,
  CATEGORY_ICONS,
  amenityKey,
  categoryKey,
  needsLegalCaution,
} from '@/features/places/presentation';
import {
  AMENITIES,
  PLACE_CATEGORIES,
  PLACE_LIMITS,
  isPlaceError,
  normalizePlaceInput,
  validatePlaceInput,
  type Amenity,
  type NewPlaceInput,
  type PlaceCategory,
  type PlaceInputErrors,
} from '@/features/places/types';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { isValidLatLng, type LatLng } from '@/lib/geo';
import { leaveScreen } from '@/lib/navigation';
import { elevation, radius, spacing, useTheme } from '@/theme';

const TILES = getDefaultTiles();

/** Community places are listed first: they are what this app adds to existing mosque maps. */
const CATEGORY_ORDER: PlaceCategory[] = [
  ...PLACE_CATEGORIES.filter(
    (category) => !['mosque', 'prayer_room', 'multifaith', 'other'].includes(category),
  ),
  'prayer_room',
  'multifaith',
  'mosque',
  'other',
];

function parsePosition(lat: unknown, lng: unknown): LatLng | null {
  const point = { lat: Number(lat), lng: Number(lng) };
  return typeof lat === 'string' && typeof lng === 'string' && isValidLatLng(point) ? point : null;
}

/**
 * Adding or editing a place, in two steps that never share the screen:
 *
 * 1. the position, on a full-screen map (drag the map under a fixed pin);
 * 2. the form, with a small still preview of the chosen position.
 *
 * The draggable map is deliberately NOT placed inside the scrolling form: a finger dragging a
 * map inside a scroll view scrolls the page instead on phones.
 */
export default function AddPlaceScreen() {
  const params = useLocalSearchParams<{ id?: string; lat?: string; lng?: string }>();
  const editingId = typeof params.id === 'string' && params.id ? params.id : null;
  const places = usePlaces();
  const location = useLocation();
  const { settings, resolved, update } = useSettings();
  const { colors, scheme } = useTheme();
  const { t, lang } = useI18n();
  const shared = places.mode === 'community';

  const pickerMap = useRef<PlacesMapHandle>(null);
  const [position, setPosition] = useState<LatLng>(() => {
    const fallback = defaultCenterForRegion(resolved.regionCode);
    return (
      parsePosition(params.lat, params.lng) ??
      location.effective ??
      // Position not known (yet): where the map was last looking, else the region's main city.
      (settings.lastView
        ? { lat: settings.lastView.lat, lng: settings.lastView.lng }
        : { lat: fallback.lat, lng: fallback.lng })
    );
  });
  // A new place starts with the position; an existing one opens on its form.
  const [picking, setPicking] = useState(editingId == null);
  /** Where the picker map is looking right now; becomes the position when confirmed. */
  const [draft, setDraft] = useState<LatLng | null>(null);
  const [positionConfirmed, setPositionConfirmed] = useState(editingId != null);
  /**
   * Opened before the phone knew where it is (a reloaded page, a link): the picker goes there
   * once it does — unless the person has already moved the map themselves.
   */
  const awaitingPosition = useRef(
    editingId == null && parsePosition(params.lat, params.lng) == null && !location.effective,
  );
  const pickerMoves = useRef(0);
  const devicePosition = location.effective;
  useEffect(() => {
    if (!awaitingPosition.current || !devicePosition) return;
    awaitingPosition.current = false;
    // The first report is the map opening; any further one is the person moving it.
    if (!picking || positionConfirmed || pickerMoves.current > 1) return;
    // The map then reports where it is, which becomes the position once confirmed.
    pickerMap.current?.flyTo(devicePosition, 17);
  }, [devicePosition, picking, positionConfirmed]);

  const [name, setName] = useState('');
  const [category, setCategory] = useState<PlaceCategory | null>(null);
  const [amenities, setAmenities] = useState<Amenity[]>([]);
  const [notes, setNotes] = useState('');
  const [hours, setHours] = useState('');
  const [address, setAddress] = useState('');
  const [ownerConsent, setOwnerConsent] = useState(false);
  const [acceptedRules, setAcceptedRules] = useState(settings.guidelinesAcceptedAt != null);
  const [errors, setErrors] = useState<PlaceInputErrors>({});
  const [rulesError, setRulesError] = useState(false);
  const [submitError, setSubmitError] = useState<TKey | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(editingId != null);

  // Editing: fill the form with the existing place.
  const { fetchPlace } = places;
  useEffect(() => {
    if (!editingId) return;
    let cancelled = false;
    fetchPlace(editingId)
      .then((place) => {
        if (cancelled) return;
        if (!place || !place.mine) {
          leaveScreen();
          return;
        }
        setName(place.name);
        setCategory(place.category);
        setAmenities(place.amenities);
        setNotes(place.notes ?? '');
        setHours(place.hours ?? '');
        setAddress(place.address ?? '');
        setOwnerConsent(place.ownerConsent);
        setPosition({ lat: place.lat, lng: place.lng });
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) leaveScreen();
      });
    return () => {
      cancelled = true;
    };
  }, [editingId, fetchPlace]);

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
  const previewMarkers = useMemo(
    () => [{ id: 'position', lat: position.lat, lng: position.lng, kind: 'mine' as const }],
    [position],
  );

  /** A corrected field stops being shown as wrong, and a past failure is no longer current. */
  const clearError = (field: keyof PlaceInputErrors) => {
    setSubmitError(null);
    setErrors((current) => {
      if (!(field in current)) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
  };

  const toggleAmenity = (amenity: Amenity) =>
    setAmenities((current) =>
      current.includes(amenity)
        ? current.filter((item) => item !== amenity)
        : [...current, amenity],
    );

  const fieldError = (field: keyof PlaceInputErrors): string | null => {
    const issue = errors[field];
    return issue ? t(`add.error_${issue}`) : null;
  };

  const confirmPosition = () => {
    if (draft) setPosition(draft);
    setDraft(null);
    setPositionConfirmed(true);
    setPicking(false);
    clearError('location');
  };

  const onSubmit = async () => {
    const input: NewPlaceInput = normalizePlaceInput({
      name,
      // The cast only reaches validation, which rejects a missing category.
      category: category as PlaceCategory,
      lat: position.lat,
      lng: position.lng,
      address,
      notes,
      hours,
      amenities,
      ownerConsent,
    });
    const found = validatePlaceInput(input);
    const missingRules = shared && !acceptedRules;
    setErrors(found);
    setRulesError(missingRules);
    setSubmitError(null);
    if (Object.keys(found).length > 0 || missingRules) return;

    setSaving(true);
    try {
      if (shared && !settings.guidelinesAcceptedAt) {
        update({ guidelinesAcceptedAt: new Date().toISOString() });
      }
      if (editingId) {
        // The place's page is right underneath and refreshes itself when it comes back into view.
        await places.update(editingId, input);
        leaveScreen();
      } else {
        const saved = await places.create(input);
        // Replace the form by the new place, so that "back" returns to the map.
        router.replace({ pathname: '/place/[id]', params: { id: saved.id } });
      }
    } catch (cause) {
      setSubmitError(`errors.${isPlaceError(cause) ? cause.code : 'unknown'}`);
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Screen>
        <Stack.Screen options={{ title: t('add.titleEdit') }} />
        <LoadingIndicator label={t('common.loading')} />
      </Screen>
    );
  }

  /* ---------------------------------- step 1: the position ---------------------------------- */

  if (picking) {
    return (
      <Screen
        scroll={false}
        padded={false}
        testID="position-picker"
        footer={
          <>
            <Button
              title={t('add.positionConfirm')}
              icon="check"
              size="lg"
              fullWidth
              onPress={confirmPosition}
              testID="confirm-position"
            />
            {positionConfirmed ? (
              <Button
                title={t('common.cancel')}
                variant="ghost"
                fullWidth
                onPress={() => {
                  setDraft(null);
                  setPicking(false);
                }}
                testID="cancel-position"
              />
            ) : null}
          </>
        }>
        <Stack.Screen options={{ title: t('add.positionTitle') }} />
        <View style={styles.flex}>
          <PlacesMap
            ref={pickerMap}
            markers={[]}
            pickMode
            userLocation={location.position}
            initialCenter={position}
            initialZoom={17}
            colorScheme={scheme}
            colors={mapColors}
            tiles={TILES}
            lang={lang}
            onRegionChange={(region) => {
              pickerMoves.current += 1;
              setDraft(region.center);
            }}
            style={StyleSheet.absoluteFill}
            testID="pick-map"
          />
          <View
            style={[
              styles.hint,
              { backgroundColor: colors.surface, borderColor: colors.border },
              elevation(2, colors.shadow),
            ]}>
            <Text variant="small" color="textSecondary">
              {t('add.positionHint')}
            </Text>
          </View>
          {location.position ? (
            <IconButton
              icon="crosshairs-gps"
              variant="floating"
              accessibilityLabel={t('add.useMyPosition')}
              onPress={() => location.position && pickerMap.current?.flyTo(location.position, 18)}
              style={styles.locate}
              testID="use-my-position"
            />
          ) : null}
        </View>
      </Screen>
    );
  }

  /* ------------------------------------ step 2: the form ------------------------------------ */

  const hasErrors = Object.keys(errors).length > 0 || rulesError;

  return (
    <Screen
      keyboardAvoiding
      testID="add-screen"
      footer={
        <>
          {hasErrors ? (
            <Banner
              tone="danger"
              message={
                rulesError && Object.keys(errors).length === 0
                  ? t('add.mustAcceptRules')
                  : t('add.fixErrors')
              }
              testID="form-errors"
            />
          ) : null}
          {submitError ? (
            <Banner tone="danger" message={t(submitError)} testID="submit-error" />
          ) : null}
          <Button
            title={editingId ? t('common.save') : shared ? t('add.submit') : t('add.submitDevice')}
            size="lg"
            fullWidth
            loading={saving}
            onPress={() => void onSubmit()}
            testID="submit-place"
          />
        </>
      }>
      <Stack.Screen options={{ title: editingId ? t('add.titleEdit') : t('add.titleNew') }} />

      <View style={styles.block}>
        <Text variant="smallStrong">{t('add.positionLabel')}</Text>
        <View
          style={[
            styles.preview,
            { borderColor: errors.location ? colors.danger : colors.border },
          ]}>
          {/* Remounted when the position changes: a still picture, not a second live map. */}
          <PlacesMap
            key={`${position.lat},${position.lng}`}
            markers={previewMarkers}
            initialCenter={position}
            initialZoom={16}
            interactive={false}
            colorScheme={scheme}
            colors={mapColors}
            tiles={TILES}
            lang={lang}
            testID="position-preview"
          />
        </View>
        {fieldError('location') ? (
          <Text variant="caption" color="danger">
            {fieldError('location')}
          </Text>
        ) : null}
        <Button
          title={t('add.positionAdjust')}
          icon="map-marker-outline"
          variant="secondary"
          onPress={() => setPicking(true)}
          testID="adjust-position"
        />
      </View>

      <TextField
        label={t('add.name')}
        value={name}
        onChangeText={(value) => {
          setName(value);
          clearError('name');
        }}
        placeholder={t('add.namePlaceholder')}
        maxLength={PLACE_LIMITS.nameMax}
        error={fieldError('name')}
        autoCapitalize="words"
        returnKeyType="done"
        testID="field-name"
      />
      {editingId && shared ? (
        <Text variant="caption" color="textMuted" testID="edit-reset-hint">
          {t('add.editResetHint')}
        </Text>
      ) : null}

      <View style={styles.block}>
        <Text variant="smallStrong">{t('add.category')}</Text>
        <View style={styles.chips} accessibilityRole="radiogroup">
          {CATEGORY_ORDER.map((option) => (
            <Chip
              key={option}
              label={t(categoryKey(option))}
              icon={CATEGORY_ICONS[option]}
              selected={category === option}
              onPress={() => {
                setCategory(option);
                clearError('category');
              }}
              testID={`category-${option}`}
            />
          ))}
        </View>
        {fieldError('category') ? (
          <Text variant="caption" color="danger">
            {fieldError('category')}
          </Text>
        ) : null}
        {category === 'mosque' ? <Banner tone="info" message={t('add.mosqueHint')} /> : null}
        {category && needsLegalCaution(category) ? (
          <Banner tone="warning" message={t('place.legalCaution')} />
        ) : null}
      </View>

      <View style={styles.block}>
        <Text variant="smallStrong">{t('add.amenities')}</Text>
        <View style={styles.chips}>
          {AMENITIES.map((amenity) => (
            <Chip
              key={amenity}
              label={t(amenityKey(amenity))}
              icon={AMENITY_ICONS[amenity]}
              selected={amenities.includes(amenity)}
              onPress={() => toggleAmenity(amenity)}
              testID={`amenity-${amenity}`}
            />
          ))}
        </View>
      </View>

      <TextField
        label={t('add.notes')}
        optionalLabel={t('common.optional')}
        value={notes}
        onChangeText={(value) => {
          setNotes(value);
          clearError('notes');
        }}
        placeholder={t('add.notesPlaceholder')}
        maxLength={PLACE_LIMITS.notesMax}
        error={fieldError('notes')}
        multiline
        testID="field-notes"
      />
      <TextField
        label={t('add.hours')}
        optionalLabel={t('common.optional')}
        value={hours}
        onChangeText={(value) => {
          setHours(value);
          clearError('hours');
        }}
        placeholder={t('add.hoursPlaceholder')}
        maxLength={PLACE_LIMITS.hoursMax}
        error={fieldError('hours')}
        testID="field-hours"
      />
      <TextField
        label={t('add.address')}
        optionalLabel={t('common.optional')}
        value={address}
        onChangeText={(value) => {
          setAddress(value);
          clearError('address');
        }}
        placeholder={t('add.addressPlaceholder')}
        maxLength={PLACE_LIMITS.addressMax}
        error={fieldError('address')}
        testID="field-address"
      />

      <Card padded={false}>
        <SwitchRow
          title={t('add.ownerConsent')}
          subtitle={t('add.ownerConsentHint')}
          icon="handshake-outline"
          value={ownerConsent}
          onValueChange={setOwnerConsent}
          testID="owner-consent"
        />
      </Card>

      {shared ? (
        <Card padded={false} style={rulesError ? { borderColor: colors.danger } : undefined}>
          <SwitchRow
            title={t('add.rulesAccept')}
            icon="shield-check-outline"
            value={acceptedRules}
            onValueChange={(value) => {
              setAcceptedRules(value);
              if (value) setRulesError(false);
            }}
            testID="accept-rules"
          />
          <View style={styles.rulesLink}>
            <Button
              title={t('add.readRules')}
              variant="ghost"
              onPress={() => router.push('/guidelines')}
            />
          </View>
        </Card>
      ) : null}

      <Text variant="caption" color="textMuted" align="center">
        {shared ? t('add.publicNotice') : t('add.deviceNotice')}
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  hint: {
    position: 'absolute',
    top: spacing.md,
    left: spacing.md,
    right: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  locate: {
    position: 'absolute',
    right: spacing.md,
    bottom: spacing.xl,
  },
  block: {
    gap: spacing.sm,
  },
  preview: {
    height: 150,
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  rulesLink: {
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.sm,
  },
});
