import { router } from 'expo-router';
import { useState } from 'react';
import { Image, Platform, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, ReduceMotion } from 'react-native-reanimated';

import { Button, Icon, Screen, Text, type IconName } from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { rounded, spacing, springs, useReduceMotion } from '@/theme';

const APP_ICON = require('../../assets/images/icon.png');

const POINTS: { icon: IconName; title: TKey; body: TKey }[] = [
  { icon: 'store', title: 'onboarding.point1Title', body: 'onboarding.point1Body' },
  { icon: 'clock-outline', title: 'onboarding.point2Title', body: 'onboarding.point2Body' },
  { icon: 'shield-check-outline', title: 'onboarding.point3Title', body: 'onboarding.point3Body' },
];

/** Time between two elements arriving (at most 60 ms, so the whole screen is in within ~0.5 s). */
const STAGGER_MS = 50;
/** How far each element rises as it fades in. */
const RISE = 12;

/**
 * The `index`-th element of the screen arriving: a fade and a 12 pt rise with the `smooth`
 * spring, a little after the one before. Nothing moves under Reduce Motion.
 */
function arrival(index: number, reduceMotion: boolean) {
  if (reduceMotion) return undefined;
  const s = springs.smooth;
  const builder = FadeInDown.springify()
    .mass(s.mass)
    .stiffness(s.stiffness)
    .damping(s.damping)
    .delay(index * STAGGER_MS)
    .reduceMotion(ReduceMotion.Never);
  // On the web, custom start values make Reanimated's generated keyframes misplace the
  // elements (seen in Chromium): the browser keeps the preset's own rise instead.
  return Platform.OS === 'web'
    ? builder
    : builder.withInitialValues({ opacity: 0, transform: [{ translateY: RISE }] });
}

/** First launch: what the app is for, and the one permission it asks — with the reason first. */
export default function WelcomeScreen() {
  const { update } = useSettings();
  const location = useLocation();
  const { t } = useI18n();
  const reduceMotion = useReduceMotion();
  const [asking, setAsking] = useState(false);

  const finish = (next: '/' | '/search') => {
    update({ onboardingDone: true });
    router.replace('/');
    if (next === '/search') router.push('/search');
  };

  const onUsePosition = async () => {
    setAsking(true);
    await location.request();
    setAsking(false);
    finish('/');
  };

  return (
    <Screen
      edges={['top', 'bottom', 'left', 'right']}
      testID="welcome-screen"
      contentStyle={styles.content}
      footer={
        <Animated.View entering={arrival(POINTS.length + 3, reduceMotion)} style={styles.actions}>
          {location.status !== 'unavailable' ? (
            <Button
              title={t('onboarding.start')}
              icon="crosshairs-gps"
              size="lg"
              fullWidth
              loading={asking}
              onPress={() => void onUsePosition()}
              testID="welcome-start"
            />
          ) : null}
          <View style={styles.secondary}>
            <Button
              title={t('onboarding.later')}
              variant="plain"
              onPress={() => finish('/search')}
              style={styles.half}
              testID="welcome-city"
            />
            <Button
              title={t('onboarding.skip')}
              variant="plain"
              onPress={() => finish('/')}
              style={styles.half}
              testID="welcome-skip"
            />
          </View>
        </Animated.View>
      }>
      <Animated.View entering={arrival(0, reduceMotion)}>
        <Image
          source={APP_ICON}
          style={styles.appIcon}
          accessibilityIgnoresInvertColors
          accessible={false}
        />
      </Animated.View>
      <View style={styles.titles}>
        <Animated.View entering={arrival(1, reduceMotion)}>
          <Text variant="largeTitle" accessibilityRole="header">
            {t('onboarding.title')}
          </Text>
        </Animated.View>
        <Animated.View entering={arrival(2, reduceMotion)}>
          <Text variant="body" color="textSecondary">
            {t('onboarding.subtitle')}
          </Text>
        </Animated.View>
      </View>

      <View style={styles.points}>
        {POINTS.map((point, index) => (
          <Animated.View
            key={point.title}
            entering={arrival(index + 3, reduceMotion)}
            style={styles.point}
            accessible>
            <View style={styles.pointIcon}>
              <Icon name={point.icon} size={28} color="primary" />
            </View>
            <View style={styles.pointTexts}>
              <Text variant="headline">{t(point.title)}</Text>
              <Text variant="subhead" color="textSecondary">
                {t(point.body)}
              </Text>
            </View>
          </Animated.View>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: spacing.screenWide + spacing.xs,
    paddingTop: spacing.xxxl,
    gap: spacing.xl,
  },
  appIcon: {
    width: 72,
    height: 72,
    ...rounded(16),
  },
  titles: {
    gap: spacing.sm,
  },
  points: {
    gap: spacing.xl,
    paddingTop: spacing.sm,
  },
  point: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.lg,
  },
  // A fixed column, so that the three titles line up whatever the width of each symbol.
  pointIcon: {
    width: 36,
    alignItems: 'center',
    paddingTop: 2,
  },
  pointTexts: {
    flex: 1,
    gap: 2,
  },
  actions: {
    gap: spacing.xs,
  },
  secondary: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  half: {
    flex: 1,
    alignSelf: 'stretch',
  },
});
