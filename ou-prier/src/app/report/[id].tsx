import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Banner, Button, Card, Icon, RowDivider, Screen, Text, TextField } from '@/components/ui';
import { usePlaces } from '@/features/places/PlacesProvider';
import {
  PLACE_LIMITS,
  REPORT_REASONS,
  isPlaceError,
  sourceOfPlaceId,
  type ReportReason,
} from '@/features/places/types';
import { useI18n, type TKey } from '@/i18n';
import { leaveScreen } from '@/lib/navigation';
import { HIT_TARGET, spacing } from '@/theme';

/** Flags a community place for review, or lets a host ask for their place to be delisted. */
export default function ReportScreen() {
  const params = useLocalSearchParams<{ id: string; owner?: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const asOwner = params.owner === '1';
  const places = usePlaces();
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
      setDone(true);
    } catch (cause) {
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
        <Banner tone="info" message={t('report.deviceOnly')} />
        <Button title={t('common.back')} variant="secondary" onPress={leaveScreen} />
      </Screen>
    );
  }

  if (done) {
    return (
      <Screen testID="report-screen">
        <Banner tone="success" message={t('report.done')} testID="report-done" />
        <Button title={t('place.backToMap')} onPress={leave} testID="report-leave" />
      </Screen>
    );
  }

  return (
    <Screen
      keyboardAvoiding
      testID="report-screen"
      footer={
        <>
          {error ? <Banner tone="danger" message={t(error)} /> : null}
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
      <Text variant="small" color="textSecondary">
        {asOwner ? t('report.ownerIntro') : t('report.intro')}
      </Text>

      <View style={styles.block}>
        <Text variant="smallStrong">{t('report.reasonLabel')}</Text>
        <Card padded={false}>
          <View accessibilityRole="radiogroup">
            {REPORT_REASONS.map((option, index) => {
              const selected = reason === option;
              return (
                <View key={option}>
                  {index > 0 ? <RowDivider /> : null}
                  <Pressable
                    onPress={() => setReason(option)}
                    accessibilityRole="radio"
                    accessibilityLabel={t(`report.${option}`)}
                    accessibilityState={{ selected, checked: selected }}
                    testID={`reason-${option}`}
                    style={({ pressed }) => [styles.option, pressed && styles.pressed]}>
                    <Icon
                      name={selected ? 'radiobox-marked' : 'radiobox-blank'}
                      size={22}
                      color={selected ? 'primary' : 'textMuted'}
                    />
                    <Text variant={selected ? 'bodyStrong' : 'body'} style={styles.flex}>
                      {t(`report.${option}`)}
                    </Text>
                  </Pressable>
                </View>
              );
            })}
          </View>
        </Card>
      </View>

      <TextField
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
  block: {
    gap: spacing.sm,
  },
  option: {
    minHeight: HIT_TARGET + 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  pressed: {
    opacity: 0.6,
  },
});
