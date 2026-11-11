import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  Banner,
  Card,
  ListRow,
  LoadingIndicator,
  RowDivider,
  Screen,
  Text,
  TextField,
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
import { leaveScreen } from '@/lib/navigation';
import { spacing } from '@/theme';

type SearchState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'results'; results: GeocodeResult[] }
  | { kind: 'error' };

/** Lets the user pick a city or an address to use instead of the phone's position. */
export default function SearchScreen() {
  const { settings, update } = useSettings();
  const location = useLocation();
  const { t, lang } = useI18n();
  const [query, setQuery] = useState('');
  const [state, setState] = useState<SearchState>({ kind: 'idle' });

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
  }, [query, lang]);

  const choose = (result: GeocodeResult) => {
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

  return (
    <Screen keyboardAvoiding testID="search-screen">
      <TextField
        label={t('search.title')}
        value={query}
        onChangeText={onChangeQuery}
        placeholder={t('search.placeholder')}
        hint={t('search.hint')}
        autoFocus
        autoCorrect={false}
        returnKeyType="search"
        testID="search-input"
      />

      {state.kind === 'loading' ? <LoadingIndicator label={t('common.loading')} /> : null}
      {state.kind === 'error' ? (
        <Banner tone="warning" message={t('search.error')} testID="search-error" />
      ) : null}
      {state.kind === 'results' && state.results.length === 0 ? (
        <Text variant="small" color="textSecondary" testID="search-empty">
          {t('search.noResults')}
        </Text>
      ) : null}
      {state.kind === 'results' && state.results.length > 0 ? (
        <Card padded={false}>
          {state.results.map((result, index) => (
            <View key={`${result.lat},${result.lng},${result.title}`}>
              {index > 0 ? <RowDivider /> : null}
              <ListRow
                icon="map-marker-outline"
                title={result.title}
                subtitle={result.subtitle || undefined}
                chevron={false}
                onPress={() => choose(result)}
                testID={`search-result-${index}`}
              />
            </View>
          ))}
        </Card>
      ) : null}

      {settings.manualLocation || location.status !== 'unavailable' ? (
        <Card padded={false}>
          <ListRow
            icon="crosshairs-gps"
            title={t('search.useMyPosition')}
            chevron={false}
            onPress={useDevice}
            testID="search-use-device"
          />
        </Card>
      ) : null}

      <Text variant="caption" color="textMuted" style={styles.attribution}>
        {t('search.attribution')}
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  attribution: {
    marginTop: spacing.sm,
  },
});
