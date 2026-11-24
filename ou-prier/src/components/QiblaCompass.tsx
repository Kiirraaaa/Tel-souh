import { useIsFocused } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View } from 'react-native';
import { useSharedValue, withSpring } from 'react-native-reanimated';

import { InlineNote } from '@/components/place/InlineNote';
import { QiblaDial } from '@/components/prayer/QiblaDial';
import { nextFacing, unwrapAngle } from '@/components/prayer/qibla-logic';
import { useCompass, type CompassSample } from '@/components/prayer/useCompass';
import { Button, InsetGroup, Text } from '@/components/ui';
import { compassAccess } from '@/features/location/compass-access';
import { useLocation } from '@/features/location/LocationProvider';
import { qiblaBearing } from '@/features/prayer/prayer-times';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n } from '@/i18n';
import { haptics } from '@/lib/haptics';
import { spacing, springConfig } from '@/theme';

const DIAL = 248;

/** What the compass callback keeps between readings (never read during render). */
type Tracking = {
  unwrapped: number | null;
  facing: boolean;
  lowAccuracy: boolean;
  qibla: number;
};

/**
 * Shows which way the Kaaba is, on a dial like Apple's Compass.
 *
 * With a compass (phones): hold the phone flat; the dial turns so that its north points north,
 * and the person turns until the qibla marker reaches the index mark at the top. Facing it
 * (within ±3°, until beyond ±8°) gives one soft haptic, turns the marker green and says so.
 * Without one (desktop browsers, permission refused): the dial stays north-up and the bearing
 * is given in degrees.
 *
 * Compass readings never go through React state: each one moves a shared value that the dial
 * follows on the UI thread, along the shortest arc. Only changes of state (first reading,
 * facing or not, accuracy low or not) re-render.
 */
export function QiblaCompass() {
  const location = useLocation();
  const { effective } = location;
  const { settings } = useSettings();
  const { t, bearing } = useI18n();
  const focused = useIsFocused();
  // Phones only share the compass with apps allowed to use the position: say so instead of
  // showing a dial that silently never turns (see compassAccess).
  const access = compassAccess(Platform.OS, location.status);
  const compassBlocked = access === 'blocked';

  // The compass turns with the phone: its bearing must be the one from where the phone is,
  // whenever that is known — even if a city was chosen by hand for the timetable. Without a
  // position, the bearing is the chosen city's, and says so.
  const from = location.position ?? effective;
  const qibla = from ? qiblaBearing(from) : 0;

  const rotation = useSharedValue(0);
  const tracking = useRef<Tracking>({ unwrapped: null, facing: false, lowAccuracy: false, qibla });
  const [live, setLive] = useState(false);
  const [facing, setFacing] = useState(false);
  const [lowAccuracy, setLowAccuracy] = useState(false);

  useEffect(() => {
    tracking.current.qibla = qibla;
  }, [qibla]);

  const onSample = ({ heading, accuracy }: CompassSample) => {
    const state = tracking.current;
    const next = unwrapAngle(state.unwrapped, heading);
    if (next == null) return;
    const first = state.unwrapped == null;
    state.unwrapped = next;
    // North on the dial points north: the dial turns by minus the heading. The first reading
    // puts it in place at once; the following ones are followed with the interactive spring.
    rotation.set(first ? -next : withSpring(-next, springConfig('interactive', false)));
    if (first) setLive(true);

    const nowFacing = nextFacing(state.facing, heading, state.qibla);
    if (nowFacing !== state.facing) {
      state.facing = nowFacing;
      setFacing(nowFacing);
      if (nowFacing) {
        haptics.snap();
        // Android and the web read the status line (a polite live region); iOS is told here.
        if (Platform.OS === 'ios') {
          AccessibilityInfo.announceForAccessibilityWithOptions(t('prayer.qiblaAligned'), {
            queue: true,
          });
        }
      }
    }

    const low = accuracy != null && accuracy <= 1;
    if (low !== state.lowAccuracy) {
      state.lowAccuracy = low;
      setLowAccuracy(low);
    }
  };

  // The sensor only runs while this screen is visible, and as soon as it is allowed.
  const compass = useCompass(focused && effective != null && access === 'allowed', onSample);

  if (!effective) return null;

  const chosenCity = location.position ? null : (settings.manualLocation?.label ?? null);

  return (
    <InsetGroup header={t('prayer.qiblaTitle')}>
      <View style={styles.content}>
        <View style={styles.centred}>
          <QiblaDial
            size={DIAL}
            qibla={qibla}
            rotation={rotation}
            live={live}
            facing={live && facing}
            letters={{
              N: t('compass.N'),
              E: t('compass.E'),
              S: t('compass.S'),
              W: t('compass.W'),
            }}
            accessibilityLabel={
              live && facing
                ? t('prayer.compassFacingAccessibility', { bearing: bearing(qibla) })
                : t('prayer.compassAccessibility', { bearing: bearing(qibla) })
            }
            testID="qibla-dial"
          />
        </View>

        <View style={styles.texts}>
          <Text variant="headline" align="center" style={styles.tabular} testID="qibla-bearing">
            {chosenCity
              ? t('prayer.qiblaBearingFrom', { bearing: bearing(qibla), place: chosenCity })
              : t('prayer.qiblaBearing', { bearing: bearing(qibla) })}
          </Text>
          <Text
            variant={live && facing ? 'subheadStrong' : 'subhead'}
            color={live && facing ? 'success' : 'textSecondary'}
            align="center"
            aria-live="polite"
            testID="qibla-status">
            {!live
              ? t('prayer.qiblaStatic')
              : facing
                ? t('prayer.qiblaAligned')
                : t('prayer.qiblaTurn')}
          </Text>
        </View>

        {compass.needsPermission ? (
          <Button
            title={t('prayer.compassEnable')}
            icon="compass-outline"
            variant="tinted"
            onPress={() => void compass.requestPermission()}
            style={styles.centred}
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
                variant="tinted"
                onPress={() => void location.request()}
                style={styles.centred}
              />
            ) : null}
          </View>
        ) : null}
        {live && lowAccuracy ? (
          <InlineNote tone="warning" icon="alert-outline" testID="compass-calibrate">
            {t('prayer.compassCalibrate')}
          </InlineNote>
        ) : null}
      </View>
    </InsetGroup>
  );
}

const styles = StyleSheet.create({
  content: {
    alignItems: 'stretch',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.lg,
  },
  texts: {
    gap: spacing.xxs,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  permission: {
    alignItems: 'center',
    gap: spacing.sm,
  },
  centred: {
    alignSelf: 'center',
  },
});
