import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { FormField } from '@/components/form/FormField';
import { InlineNote } from '@/components/place/InlineNote';
import { celebrateEntering } from '@/components/place/celebrate';
import {
  Button,
  Icon,
  InsetGroup,
  PressableScale,
  RowDivider,
  Screen,
  Text,
} from '@/components/ui';
import { usePlaces } from '@/features/places/PlacesProvider';
import {
  PLACE_LIMITS,
  REPORT_REASONS,
  isPlaceError,
  sourceOfPlaceId,
  type ReportReason,
} from '@/features/places/types';
import { useI18n, type TKey } from '@/i18n';
import { haptics } from '@/lib/haptics';
import { leaveScreen } from '@/lib/navigation';
import { controlHeights, spacing, useMotion, useTheme } from '@/theme';

/** Flags a community place for review, or lets a host ask for their place to be delisted. */
export default function ReportScreen() {
  const params = useLocalSearchParams<{ id: string; owner?: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const asOwner = params.owner === '1';
  const places = usePlaces();
  const { colors } = useTheme();
  const motion = useMotion();
  const { t } = useI18n();

  const [reason, setReason] = useState<ReportReason | null>(asOwner ? 'owner_refuses' : null);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<TKey | null>(null);

  const reportable = sourceOfPlaceId(id) === 'community';

  const onSubmit = async () => {
    if (!reason) return;
    setSending(true);
    setError(null);
    try {
      await places.report(id, reason, comment.trim() || null);
      haptics.success();
      setDone(true);
    } catch (cause) {
      haptics.error();
      const code = isPlaceError(cause) ? cause.code : 'unknown';
      // A host speaks for their own premises: the database accepts a couple of removal
      // requests per account, and "try again tomorrow" would be the wrong thing to say.
      setError(
        code === 'rate_limited' && reason === 'owner_refuses'
          ? 'report.ownerLimit'
          : `errors.${code}`,
      );
    } finally {
      setSending(false);
    }
  };

  /** Back to the map: the reported place is hidden for this user, so its page is gone. */
  const leave = () => {
    if (router.canDismiss()) router.dismissAll();
    router.replace('/');
  };

  if (!reportable) {
    return (
      <Screen testID="report-screen">
        <InlineNote tone="info" icon="information-outline">
          {t('report.deviceOnly')}
        </InlineNote>
        <Button title={t('common.back')} variant="tinted" onPress={leaveScreen} />
      </Screen>
    );
  }

  if (done) {
    return (
      <Screen testID="report-screen" contentStyle={styles.centred}>
        <View style={styles.done} testID="report-done" accessibilityLiveRegion="polite">
          <Animated.View entering={celebrateEntering(motion.reduceMotion)}>
            <Icon name="check-circle" size={64} color="success" />
          </Animated.View>
          <Text variant="title2" align="center" accessibilityRole="header">
            {t('report.doneTitle')}
          </Text>
          <Text variant="body" color="textSecondary" align="center">
            {t('report.doneBody')}
          </Text>
          <Button
            title={t('place.backToMap')}
            size="lg"
            onPress={leave}
            testID="report-leave"
            style={styles.leave}
          />
        </View>
      </Screen>
    );
  }

  return (
    <Screen
      keyboardAvoiding
      testID="report-screen"
      footer={
        <>
          {error ? (
            <InlineNote tone="danger" icon="alert-circle-outline" alert>
              {t(error)}
            </InlineNote>
          ) : null}
          <Button
            title={t('report.submit')}
            size="lg"
            fullWidth
            disabled={!reason}
            loading={sending}
            onPress={() => void onSubmit()}
            testID="report-submit"
          />
        </>
      }>
      <Text variant="subhead" color="textSecondary" style={styles.intro}>
        {asOwner ? t('report.ownerIntro') : t('report.intro')}
      </Text>

      <InsetGroup header={t('report.reasonLabel')}>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('report.reasonLabel')}>
          {REPORT_REASONS.map((option, index) => {
            const selected = reason === option;
            return (
              <View key={option}>
                {index > 0 ? <RowDivider inset="text" /> : null}
                <PressableScale
                  onPress={() => setReason(option)}
                  haptic={selected ? undefined : 'selection'}
                  // A list row: it highlights instead of shrinking.
                  scale={false}
                  dim={false}
                  accessibilityRole="radio"
                  accessibilityLabel={t(`report.${option}`)}
                  accessibilityState={{ selected, checked: selected }}
                  aria-checked={selected}
                  testID={`reason-${option}`}
                  style={styles.option}
                  pressedStyle={{ backgroundColor: colors.fillStrong }}>
                  <Text variant="body" style={styles.flex}>
                    {t(`report.${option}`)}
                  </Text>
                  <View style={styles.check}>
                    {selected ? (
                      <Icon name="check" size={20} color="primary" weight="semibold" />
                    ) : null}
                  </View>
                </PressableScale>
              </View>
            );
          })}
        </View>
      </InsetGroup>

      <FormField
        label={t('report.comment')}
        optionalLabel={t('common.optional')}
        value={comment}
        onChangeText={setComment}
        placeholder={t('report.commentPlaceholder')}
        maxLength={PLACE_LIMITS.reportCommentMax}
        multiline
        testID="report-comment"
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  centred: {
    flex: 1,
    justifyContent: 'center',
  },
  intro: {
    paddingHorizontal: spacing.lg,
  },
  option: {
    minHeight: controlHeights.row,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 11,
  },
  check: {
    width: 20,
    alignItems: 'center',
  },
  done: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xxxl,
  },
  leave: {
    alignSelf: 'center',
    marginTop: spacing.lg,
  },
});
