import { Stack, router, useLocalSearchParams } from 'expo-router';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { use, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, type TextInputInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ChoiceTiles } from '@/components/form/ChoiceTiles';
import { FormField } from '@/components/form/FormField';
import { GLASS_CHROME } from '@/components/navigation/chrome';
import { InlineNote } from '@/components/place/InlineNote';
import {
  Button,
  Chip,
  Icon,
  IconButton,
  InsetGroup,
  ListRow,
  Material,
  RowDivider,
  Screen,
  SectionFooter,
  SectionHeader,
  Skeleton,
  SwitchRow,
  Text,
  useMaterialKind,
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
import { haptics } from '@/lib/haptics';
import { leaveScreen } from '@/lib/navigation';
import { MAX_CONTENT_WIDTH, radius, rounded, spacing, useTheme } from '@/theme';

const TILES = getDefaultTiles();
const IOS = Platform.OS === 'ios';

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
  const { colors, scheme, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const materialKind = useMaterialKind();
  // Height of the navigation bar: the picker's map runs under it on iPhone.
  const headerHeight = use(HeaderHeightContext) ?? 0;
  const { t, lang } = useI18n();
  const shared = places.mode === 'community';

  const pickerMap = useRef<PlacesMapHandle>(null);
  const addressInput = useRef<TextInputInstance>(null);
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
    if (Object.keys(found).length > 0 || missingRules) {
      haptics.warning();
      return;
    }

    setSaving(true);
    try {
      if (shared && !settings.guidelinesAcceptedAt) {
        update({ guidelinesAcceptedAt: new Date().toISOString() });
      }
      if (editingId) {
        // The place's page is right underneath and refreshes itself when it comes back into view.
        await places.update(editingId, input);
        haptics.success();
        leaveScreen();
      } else {
        const saved = await places.create(input);
        haptics.success();
        // Replace the form by the new place, so that "back" returns to the map.
        router.replace({ pathname: '/place/[id]', params: { id: saved.id } });
      }
    } catch (cause) {
      haptics.error();
      setSubmitError(`errors.${isPlaceError(cause) ? cause.code : 'unknown'}`);
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Screen>
        <Stack.Screen options={{ title: t('add.titleEdit') }} />
        <View
          style={styles.form}
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t('common.loading')}>
          <Skeleton height={PREVIEW_HEIGHT} radius={radius.lg} />
          <Skeleton height={48} radius={radius.lg} />
          <Skeleton height={200} radius={radius.lg} />
        </View>
      </Screen>
    );
  }

  /* ---------------------------------- step 1: the position ---------------------------------- */

  if (picking) {
    return (
      <View style={[styles.flex, { backgroundColor: colors.background }]} testID="position-picker">
        <Stack.Screen
          options={{
            title: t('add.positionTitle'),
            // iPhone: the map runs under the bar (glass on iOS 26, a blur before).
            ...(IOS
              ? {
                  headerTransparent: true,
                  ...(GLASS_CHROME ? null : { headerBlurEffect: 'systemChromeMaterial' as const }),
                }
              : null),
          }}
        />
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
            systemBars={{ top: IOS ? headerHeight : 0, bottom: 0 }}
            onRegionChange={(region) => {
              pickerMoves.current += 1;
              setDraft(region.center);
            }}
            style={StyleSheet.absoluteFill}
            testID="pick-map"
          />
          <View
            pointerEvents="box-none"
            style={[styles.hintArea, { paddingTop: (IOS ? headerHeight : 0) + spacing.md }]}>
            <View style={[styles.hintShadow, materialKind !== 'glass' && shadows.floating]}>
              <Material style={styles.hint}>
                <Text variant="subhead" align="center">
                  {t('add.positionHint')}
                </Text>
              </Material>
            </View>
            {/* Top trailing, under the hint, as Maps places its location button. */}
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
        </View>
        <Material
          style={[
            styles.pickerBar,
            { paddingBottom: insets.bottom + spacing.md },
            materialKind === 'solid' && {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: colors.separator,
            },
          ]}>
          <View style={styles.pickerBarInner}>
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
                variant="plain"
                fullWidth
                onPress={() => {
                  setDraft(null);
                  setPicking(false);
                }}
                testID="cancel-position"
              />
            ) : null}
          </View>
        </Material>
      </View>
    );
  }

  /* ------------------------------------ step 2: the form ------------------------------------ */

  const hasErrors = Object.keys(errors).length > 0 || rulesError;
  const categoryOptions = CATEGORY_ORDER.map((option) => ({
    value: option,
    label: t(categoryKey(option)),
    icon: CATEGORY_ICONS[option],
  }));

  return (
    <Screen
      keyboardAvoiding
      testID="add-screen"
      footer={
        <>
          {hasErrors ? (
            <InlineNote tone="danger" icon="alert-circle-outline" alert testID="form-errors">
              {rulesError && Object.keys(errors).length === 0
                ? t('add.mustAcceptRules')
                : t('add.fixErrors')}
            </InlineNote>
          ) : null}
          {submitError ? (
            <InlineNote tone="danger" icon="alert-circle-outline" alert testID="submit-error">
              {t(submitError)}
            </InlineNote>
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
      <Stack.Screen
        options={{
          title: editingId ? t('add.titleEdit') : t('add.titleNew'),
          // The position picker made this same screen's bar see-through, and options are
          // merged, never reset: put the plain bar back (iOS 26 draws its glass either way).
          ...(IOS && !GLASS_CHROME
            ? { headerTransparent: false, headerBlurEffect: undefined }
            : null),
        }}
      />

      <View style={styles.form}>
        {/* The chosen position: a still picture, with the way back to the full map. */}
        <View>
          <View
            style={[
              styles.preview,
              { backgroundColor: colors.surfaceAlt },
              errors.location ? { borderColor: colors.danger, borderWidth: 1.5 } : null,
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
            <View style={[styles.adjust, shadows.floating]}>
              <Button
                title={t('add.positionAdjust')}
                icon="map-marker-outline"
                variant="tinted"
                size="sm"
                onPress={() => setPicking(true)}
                testID="adjust-position"
              />
            </View>
          </View>
          {fieldError('location') ? (
            <FieldMessage testID="field-location-error">{fieldError('location')}</FieldMessage>
          ) : null}
        </View>

        <FormField
          label={t('add.name')}
          value={name}
          onChangeText={(value) => {
            setName(value);
            clearError('name');
          }}
          placeholder={t('add.namePlaceholder')}
          maxLength={PLACE_LIMITS.nameMax}
          error={fieldError('name')}
          hint={editingId && shared ? t('add.editResetHint') : undefined}
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType="done"
          testID="field-name"
        />

        <View>
          <SectionHeader title={t('add.category')} />
          <ChoiceTiles
            options={categoryOptions}
            selected={category}
            onSelect={(option) => {
              setCategory(option);
              clearError('category');
            }}
            accessibilityLabel={t('add.category')}
            testIDPrefix="category-"
            invalid={Boolean(errors.category)}
          />
          {fieldError('category') ? (
            <FieldMessage testID="field-category-error">{fieldError('category')}</FieldMessage>
          ) : null}
        </View>
        {category === 'mosque' ? (
          <InlineNote tone="info" icon="information-outline">
            {t('add.mosqueHint')}
          </InlineNote>
        ) : null}
        {category && needsLegalCaution(category) ? (
          <InlineNote tone="warning" icon="alert-outline">
            {t('place.legalCaution')}
          </InlineNote>
        ) : null}

        <View>
          <SectionHeader title={t('add.amenities')} />
          <View style={[styles.chips, { backgroundColor: colors.surface }]}>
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

        <FormField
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
        <FormField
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
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => addressInput.current?.focus()}
          testID="field-hours"
        />
        <FormField
          inputRef={addressInput}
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
          autoComplete="street-address"
          textContentType="fullStreetAddress"
          returnKeyType="done"
          testID="field-address"
        />

        <InsetGroup footer={t('add.ownerConsentHint')}>
          <SwitchRow
            title={t('add.ownerConsent')}
            icon="handshake-outline"
            value={ownerConsent}
            onValueChange={setOwnerConsent}
            testID="owner-consent"
          />
        </InsetGroup>

        {shared ? (
          <View>
            <InsetGroup
              style={rulesError ? { borderColor: colors.danger, borderWidth: 1.5 } : undefined}>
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
              <RowDivider />
              <ListRow
                title={t('add.readRules')}
                icon="open-in-new"
                iconStyle="plain"
                onPress={() => router.push('/guidelines')}
              />
            </InsetGroup>
            {rulesError ? (
              <FieldMessage testID="accept-rules-error">{t('add.mustAcceptRules')}</FieldMessage>
            ) : (
              <SectionFooter>{t('add.publicNotice')}</SectionFooter>
            )}
          </View>
        ) : (
          <SectionFooter>{t('add.deviceNotice')}</SectionFooter>
        )}
      </View>
    </Screen>
  );
}

/** What is wrong with a group, right under it, in the danger colour. */
function FieldMessage({ children, testID }: { children: string | null; testID?: string }) {
  return (
    <View style={styles.message} testID={testID}>
      <Icon name="alert-circle-outline" size={15} color="danger" />
      <Text variant="footnote" color="danger" accessibilityLiveRegion="polite" style={styles.flex}>
        {children}
      </Text>
    </View>
  );
}

const PREVIEW_HEIGHT = 160;

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  form: {
    gap: spacing.xl,
  },
  hintArea: {
    position: 'absolute',
    top: 0,
    left: spacing.screen,
    right: spacing.screen,
  },
  hintShadow: {
    alignSelf: 'center',
    ...rounded(radius.lg),
    maxWidth: 420,
  },
  hint: {
    ...rounded(radius.lg),
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
  },
  locate: {
    alignSelf: 'flex-end',
    marginTop: spacing.md,
  },
  pickerBar: {
    alignItems: 'center',
  },
  pickerBarInner: {
    width: '100%',
    maxWidth: MAX_CONTENT_WIDTH,
    paddingHorizontal: spacing.screen,
    paddingTop: spacing.md,
    gap: spacing.xs,
  },
  preview: {
    height: PREVIEW_HEIGHT,
    ...rounded(radius.lg),
    overflow: 'hidden',
  },
  adjust: {
    position: 'absolute',
    top: spacing.sm,
    right: spacing.sm,
    borderRadius: 999,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    padding: spacing.md,
    ...rounded(radius.lg),
  },
  message: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingTop: 6,
  },
});
