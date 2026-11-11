import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button, Icon, Screen, Text, type IconName } from '@/components/ui';
import { useLocation } from '@/features/location/LocationProvider';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n, type TKey } from '@/i18n';
import { radius, spacing, useTheme } from '@/theme';

const POINTS: { icon: IconName; title: TKey; body: TKey }[] = [
  { icon: 'store', title: 'onboarding.point1Title', body: 'onboarding.point1Body' },
  { icon: 'clock-outline', title: 'onboarding.point2Title', body: 'onboarding.point2Body' },
  { icon: 'shield-check-outline', title: 'onboarding.point3Title', body: 'onboarding.point3Body' },
];

/** First launch: what the app is for, and the one permission it asks — with the reason first. */
export default function WelcomeScreen() {
  const { update } = useSettings();
  const location = useLocation();
  const { colors } = useTheme();
  const { t } = useI18n();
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
      footer={
        <>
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
          <Button
            title={t('onboarding.later')}
            variant="secondary"
            size="lg"
            fullWidth
            onPress={() => finish('/search')}
            testID="welcome-city"
          />
          <Button
            title={t('onboarding.skip')}
            variant="ghost"
            fullWidth
            onPress={() => finish('/')}
            testID="welcome-skip"
          />
        </>
      }>
      <View style={styles.hero}>
        <View style={[styles.logo, { backgroundColor: colors.primary }]}>
          <Icon name="hands-pray" size={40} color="onPrimary" />
        </View>
        <Text variant="display" align="center" accessibilityRole="header">
          {t('onboarding.title')}
        </Text>
      </View>

      <View style={styles.points}>
        {POINTS.map((point) => (
          <View key={point.title} style={styles.point}>
            <View style={[styles.pointIcon, { backgroundColor: colors.primarySoft }]}>
              <Icon name={point.icon} size={24} color="onPrimarySoft" />
            </View>
            <View style={styles.pointTexts}>
              <Text variant="subheading">{t(point.title)}</Text>
              <Text variant="small" color="textSecondary">
                {t(point.body)}
              </Text>
            </View>
          </View>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: {
    alignItems: 'center',
    gap: spacing.lg,
    paddingTop: spacing.xl,
  },
  logo: {
    width: 84,
    height: 84,
    borderRadius: radius.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  points: {
    gap: spacing.xl,
    paddingTop: spacing.lg,
  },
  point: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  pointIcon: {
    width: 48,
    height: 48,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pointTexts: {
    flex: 1,
    gap: 2,
  },
});
