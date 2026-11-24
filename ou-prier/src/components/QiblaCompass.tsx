import { useIsFocused } from 'expo-router';
import { Platform, StyleSheet, View } from 'react-native';

import { Banner, Button, Card, Icon, Text } from '@/components/ui';
import { compassAccess } from '@/features/location/compass-access';
import { useLocation } from '@/features/location/LocationProvider';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useHeading } from '@/features/location/useHeading';
import { qiblaBearing } from '@/features/prayer/prayer-times';
import { useI18n } from '@/i18n';
import { angleDelta } from '@/lib/geo';
import { radius, spacing, useTheme } from '@/theme';

const DIAL = 220;
/** Within this many degrees the phone counts as facing the qibla. */
const ALIGNED_WITHIN = 5;

/**
 * Shows which way the Kaaba is.
 *
 * With a compass (phones): hold the phone flat; the dial turns so the arrow points to the
 * qibla, and the user turns until the arrow points up. Without one (desktop browsers): the
 * dial stays north-up and the bearing is given in degrees.
 */
export function QiblaCompass() {
  const location = useLocation();
  const { effective } = location;
  const { settings } = useSettings();
  const { colors } = useTheme();
  const { t, bearing } = useI18n();
  const focused = useIsFocused();
  // Phones only share the compass with apps allowed to use the position: say so instead of
  // showing a dial that silently never turns (see compassAccess).
  const access = compassAccess(Platform.OS, location.status);
  const compassBlocked = access === 'blocked';
  // The sensor only runs while this screen is visible, and as soon as it is allowed.
  const compass = useHeading(focused && effective != null && access === 'allowed');

  if (!effective) return null;

  // The compass turns with the phone: its bearing must be the one from where the phone is,
  // whenever that is known — even if a city was chosen by hand for the timetable. Without a
  // position, the bearing is the chosen city's, and says so.
  const chosenCity = location.position ? null : (settings.manualLocation?.label ?? null);
  const qibla = qiblaBearing(location.position ?? effective);
  const heading = compass.heading;
  // Rotating the dial by -heading puts north where it really is; the arrow sits at the qibla bearing on the dial.
  const dialRotation = heading == null ? 0 : -heading;
  const aligned = heading != null && Math.abs(angleDelta(heading, qibla)) <= ALIGNED_WITHIN;
  const lowAccuracy = heading != null && compass.accuracy != null && compass.accuracy <= 1;

  return (
    <Card>
      <View style={styles.content}>
        <View
          style={[
            styles.dial,
            {
              borderColor: aligned ? colors.success : colors.separator,
              backgroundColor: colors.fill,
            },
            { transform: [{ rotate: `${dialRotation}deg` }] },
          ]}
          accessible
          accessibilityRole="image"
          accessibilityLabel={t('prayer.compassAccessibility', { bearing: bearing(qibla) })}
          testID="qibla-dial">
          <Text variant="footnoteStrong" color="danger" style={styles.north}>
            {t('compass.N')}
          </Text>
          <View style={[styles.arrowArm, { transform: [{ rotate: `${qibla}deg` }] }]}>
            <Icon name="navigation" size={44} color={aligned ? 'success' : 'primary'} />
          </View>
          <View style={[styles.hub, { backgroundColor: colors.textMuted }]} />
        </View>

        <Text variant="numeric" testID="qibla-bearing">
          {chosenCity
            ? t('prayer.qiblaBearingFrom', { bearing: bearing(qibla), place: chosenCity })
            : t('prayer.qiblaBearing', { bearing: bearing(qibla) })}
        </Text>
        <Text variant="subhead" color={aligned ? 'success' : 'textSecondary'} align="center">
          {heading == null
            ? t('prayer.qiblaStatic')
            : aligned
              ? t('prayer.qiblaAligned')
              : t('prayer.qiblaTurn')}
        </Text>

        {compass.needsPermission ? (
          <Button
            title={t('prayer.compassEnable')}
            icon="compass-outline"
            variant="secondary"
            onPress={() => void compass.requestPermission()}
          />
        ) : null}
        {compassBlocked ? (
          <View style={styles.permission} testID="compass-permission">
            <Text variant="footnote" color="textSecondary" align="center">
              {t('prayer.compassNeedsLocation')}
            </Text>
            {location.canAskAgain && location.status !== 'unavailable' ? (
              <Button
                title={t('map.locationAllow')}
                icon="crosshairs-gps"
                variant="secondary"
                onPress={() => void location.request()}
              />
            ) : null}
          </View>
        ) : null}
        {lowAccuracy ? <Banner tone="warning" message={t('prayer.compassCalibrate')} /> : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  content: {
    alignItems: 'center',
    gap: spacing.sm,
  },
  permission: {
    alignItems: 'center',
    gap: spacing.sm,
  },
  dial: {
    width: DIAL,
    height: DIAL,
    borderRadius: radius.pill,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: spacing.sm,
  },
  north: {
    position: 'absolute',
    top: spacing.sm,
  },
  /** A full-height arm rotated around the dial centre, with the arrow at its outer end. */
  arrowArm: {
    position: 'absolute',
    width: 48,
    height: DIAL - 56,
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  hub: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
