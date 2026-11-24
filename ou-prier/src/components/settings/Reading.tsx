import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Icon, Text, type IconName } from '@/components/ui';
import { useI18n } from '@/i18n';
import { spacing } from '@/theme';

/** A comfortable line length for long text on wide screens (about 70 characters of body). */
const READING_WIDTH = 640;

/** The column of a reading page (charter, privacy): full width on a phone, 640 at most. */
export function ReadingColumn({ children }: { children: ReactNode }) {
  return <View style={styles.column}>{children}</View>;
}

/** A section of a reading page: a `headline` title, with a small tinted symbol, then its text. */
export function ReadingSection({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: IconName;
  children: ReactNode;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionTitle}>
        {icon ? <Icon name={icon} size={20} color="primary" /> : null}
        <Text variant="headline" accessibilityRole="header" style={styles.flex}>
          {title}
        </Text>
      </View>
      {children}
    </View>
  );
}

/** One item of a list: a small tinted symbol where a typed bullet would be, then the text. */
export function ReadingItem({
  icon = 'check-circle-outline',
  children,
}: {
  icon?: IconName;
  children: ReactNode;
}) {
  return (
    <View style={styles.item}>
      {/* Centres the 20 pt symbol on the first 22 pt line of body text. */}
      <View style={styles.itemIcon}>
        <Icon name={icon} size={20} color="primary" />
      </View>
      <Text variant="body" style={styles.flex}>
        {children}
      </Text>
    </View>
  );
}

/** "Dernière mise à jour : 11 novembre 2026", in footnote. `date` is `YYYY-MM-DD`. */
export function UpdatedLine({ date }: { date: string }) {
  const { t, lang } = useI18n();
  // Noon, so that no time zone moves the day.
  const day = new Date(`${date}T12:00:00`);
  const formatted = Number.isNaN(day.getTime())
    ? date
    : day.toLocaleDateString(lang, { day: 'numeric', month: 'long', year: 'numeric' });
  return (
    <Text variant="footnote" color="textSecondary">
      {t('reading.updated', { date: formatted })}
    </Text>
  );
}

const styles = StyleSheet.create({
  column: {
    width: '100%',
    maxWidth: READING_WIDTH,
    alignSelf: 'center',
    gap: spacing.xl,
    paddingHorizontal: spacing.xs,
  },
  section: {
    gap: spacing.sm,
  },
  sectionTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  flex: {
    flex: 1,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
  },
  itemIcon: {
    height: 22,
    justifyContent: 'center',
  },
});
