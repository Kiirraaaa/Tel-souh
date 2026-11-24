import { Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { SearchInput } from '@/components/form/SearchInput';
import {
  Banner,
  Button,
  EmptyState,
  InsetGroup,
  ListRow,
  RowDivider,
  Screen,
  SectionFooter,
  Skeleton,
} from '@/components/ui';
import {
  GEOCODE_DEBOUNCE_MS,
  GEOCODE_MIN_CHARS,
  searchLocations,
  type GeocodeResult,
} from '@/features/location/geocode';
import { useLocation } from '@/features/location/LocationProvider';
import { useSettings } from '@/features/settings/SettingsProvider';
import { useI18n } from '@/i18n';
import { haptics } from '@/lib/haptics';
import { leaveScreen } from '@/lib/navigation';
import { controlHeights, radius, spacing } from '@/theme';

type SearchState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'results'; results: GeocodeResult[] }
  | { kind: 'error' };

/**
 * Lets the user pick a city or an address to use instead of the phone's position. Shaped like
 * iOS search: the field at the top with "Annuler" beside it (no navigation bar), the phone's
 * position first, then the results.
 */
export default function SearchScreen() {
  const { settings, update } = useSettings();
  const location = useLocation();
  const { t, lang } = useI18n();
  const [query, setQuery] = useState('');
  const [state, setState] = useState<SearchState>({ kind: 'idle' });
  /** Bumped by "Réessayer" to run the same search again. */
  const [attempt, setAttempt] = useState(0);

  /** Typing decides at once what the screen shows; the search itself follows in the effect. */
  const onChangeQuery = (text: string) => {
    setQuery(text);
    setState(text.trim().length < GEOCODE_MIN_CHARS ? { kind: 'idle' } : { kind: 'loading' });
  };

  // Search while typing, politely: wait for a pause, cancel the previous request.
  useEffect(() => {
    const text = query.trim();
    if (text.length < GEOCODE_MIN_CHARS) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      searchLocations(text, { lang, signal: abort.signal })
        .then((results) => {
          if (results && !abort.signal.aborted) setState({ kind: 'results', results });
        })
        .catch(() => {
          if (!abort.signal.aborted) setState({ kind: 'error' });
        });
    }, GEOCODE_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query, lang, attempt]);

  const retry = () => {
    setState({ kind: 'loading' });
    setAttempt((value) => value + 1);
  };

  const choose = (result: GeocodeResult) => {
    haptics.selection();
    const label = result.subtitle
      ? `${result.title}, ${result.subtitle.split(', ')[0]}`
      : result.title;
    update({
      manualLocation: {
        lat: result.lat,
        lng: result.lng,
        label,
        chosenAt: new Date().getTime(),
      },
    });
    leaveScreen();
  };

  const useDevice = () => {
    update({ manualLocation: null });
    if (location.status !== 'granted') void location.request();
    leaveScreen();
  };

  const showDevice = settings.manualLocation != null || location.status !== 'unavailable';

  return (
    <Screen keyboardAvoiding edges={['top', 'left', 'right', 'bottom']} testID="search-screen">
      <Stack.Screen options={{ headerShown: false }} />

      <View style={styles.top}>
        <View style={styles.bar}>
          <SearchInput
            value={query}
            onChangeText={onChangeQuery}
            placeholder={t('search.placeholder')}
            accessibilityLabel={t('search.title')}
            clearLabel={t('search.clear')}
            autoFocus
            autoCorrect={false}
            autoCapitalize="words"
            returnKeyType="search"
            testID="search-input"
          />
          <Button
            title={t('common.cancel')}
            variant="plain"
            onPress={leaveScreen}
            testID="search-cancel"
            style={styles.cancel}
          />
        </View>
        {state.kind === 'idle' ? <SectionFooter>{t('search.hint')}</SectionFooter> : null}
      </View>

      {showDevice ? (
        <InsetGroup>
          <ListRow
            icon="navigation"
            title={t('search.useMyPosition')}
            chevron={false}
            onPress={useDevice}
            testID="search-use-device"
          />
        </InsetGroup>
      ) : null}

      {state.kind === 'loading' ? (
        <InsetGroup>
          <View accessible accessibilityRole="progressbar" accessibilityLabel={t('common.loading')}>
            {[0.56, 0.42, 0.5].map((width, index) => (
              <View key={index}>
                {index > 0 ? <RowDivider /> : null}
                <View style={styles.skeletonRow}>
                  <Skeleton width={22} height={22} radius={radius.pill} />
                  <View style={styles.skeletonLines}>
                    <Skeleton width={`${width * 100}%`} height={14} />
                    <Skeleton width={`${width * 70}%`} height={11} />
                  </View>
                </View>
              </View>
            ))}
          </View>
        </InsetGroup>
      ) : null}

      {state.kind === 'error' ? (
        <Banner
          tone="warning"
          message={t('search.error')}
          actionLabel={t('common.retry')}
          onAction={retry}
          testID="search-error"
        />
      ) : null}

      {state.kind === 'results' && state.results.length === 0 ? (
        <EmptyState
          icon="magnify"
          title={t('search.noResults')}
          message={t('search.noResultsHint')}
          actionLabel={t('search.clear')}
          onAction={() => onChangeQuery('')}
          testID="search-empty"
        />
      ) : null}

      {state.kind === 'results' && state.results.length > 0 ? (
        <InsetGroup>
          {state.results.map((result, index) => (
            <View key={`${result.lat},${result.lng},${result.title}`}>
              {index > 0 ? <RowDivider /> : null}
              <ListRow
                icon="map-marker-outline"
                iconStyle="plain"
                iconColor="textSecondary"
                title={result.title}
                subtitle={result.subtitle || undefined}
                chevron={false}
                onPress={() => choose(result)}
                testID={`search-result-${index}`}
              />
            </View>
          ))}
        </InsetGroup>
      ) : null}

      <SectionFooter>{t('search.attribution')}</SectionFooter>
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: {
    gap: spacing.xxs,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  cancel: {
    marginRight: -spacing.md,
  },
  // A result row being loaded: where its symbol and its two lines will be.
  skeletonRow: {
    minHeight: controlHeights.rowWithSubtitle,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md + 4,
    paddingHorizontal: spacing.lg + 4,
  },
  skeletonLines: {
    flex: 1,
    gap: spacing.sm,
  },
});
