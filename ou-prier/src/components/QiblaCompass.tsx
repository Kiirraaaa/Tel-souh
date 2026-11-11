import { useIsFocused } from 'expo-router';
import { Platform, StyleSheet, View } from 'react-native';

import { Banner, Button, Card, Icon, Text } from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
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
  const { colors } = useTheme();
  const { t, bearing } = useI18n();
  const focused = useIsFocused();
  // On phones the system only shares the compass with apps allowed to use the position —
  // including for someone who chose a city by hand. Say so instead of showing a dial that
  // silently never turns. (Browsers have their own, separate compass permission.)
  const compassBlocked = Platform.OS !== 'web' && location.status !== 'granted';
  // The sensor only runs while this screen is visible; it starts as soon as it is allowed.
  const compass = useHeading(focused && effective != null && !compassBlocked);

  if (!effective) return null;

  const qibla = qiblaBearing(effective);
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
              borderColor: aligned ? colors.success : colors.border,
              backgroundColor: colors.surfaceAlt,
            },
            { transform: [{ rotate: `${dialRotation}deg` }] },
          ]}
          accessible
          accessibilityRole="image"
          accessibilityLabel={t('prayer.compassAccessibility', { bearing: bearing(qibla) })}
          testID="qibla-dial">
          <Text variant="smallStrong" color="danger" style={styles.north}>
            {t('compass.N')}
          </Text>
          <View style={[styles.arrowArm, { transform: [{ rotate: `${qibla}deg` }] }]}>
            <Icon name="navigation" size={44} color={aligned ? 'success' : 'primary'} />
          </View>
          <View style={[styles.hub, { backgroundColor: colors.textMuted }]} />
        </View>

        <Text variant="numeric" testID="qibla-bearing">
          {t('prayer.qiblaBearing', { bearing: bearing(qibla) })}
        </Text>
        <Text variant="small" color={aligned ? 'success' : 'textSecondary'} align="center">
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
            <Text variant="caption" color="textSecondary" align="center">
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
    borderWidth: 3,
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
